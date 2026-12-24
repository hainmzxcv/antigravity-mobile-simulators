#!/usr/bin/env python3
"""
Antigravity PerfettoSQL Auto-Analyzer
Runs Google Perfetto TraceProcessor SQL queries on a .perfetto-trace file and outputs
a structured JSON diagnostic report (Startup TTID & breakdowns, FrameTimeline Jank & P50-P99,
worst jank frames with exact Main/Render/RN JS slices, Main-thread stalls, Binder IPC,
ART GC pauses, lock contention, thread scheduling states, memory RSS, and ranked bottlenecks).
"""

import argparse
import json
import math
import os
import sys
import traceback


def round1(v):
    try:
        return round(float(v), 1)
    except Exception:
        return 0.0


def round2(v):
    try:
        return round(float(v), 2)
    except Exception:
        return 0.0


def percentile(sorted_vals, p):
    if not sorted_vals:
        return 0.0
    n = len(sorted_vals)
    idx = (n - 1) * (p / 100.0)
    lo = int(math.floor(idx))
    hi = min(n - 1, lo + 1)
    frac = idx - lo
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * frac


def safe_query(tp, sql):
    try:
        rows = []
        for r in tp.query(sql):
            rows.append({k: getattr(r, k) for k in dir(r) if not k.startswith("_") and not callable(getattr(r, k))})
        return rows, None
    except Exception as e:
        return [], str(e).splitlines()[0][:200]


def sql_str(s):
    return "'" + str(s or "").replace("'", "''") + "'"


def analyze_trace(trace_path, package_name="", budgets=None):
    budgets = budgets or {}
    if not os.path.isfile(trace_path):
        return {"ok": False, "available": True, "error": f"Trace file not found: {trace_path}"}

    try:
        from perfetto.trace_processor import TraceProcessor
    except Exception as e:
        return {
            "ok": False,
            "available": False,
            "error": f"Python 'perfetto' package not available ({e}). Install with: pip3 install perfetto",
        }

    tp = None
    try:
        tp = TraceProcessor(trace=trace_path)

        # 1. Trace bounds
        bounds_rows, _ = safe_query(
            tp,
            "SELECT start_ts, end_ts, (end_ts - start_ts) / 1e6 AS dur_ms FROM trace_bounds LIMIT 1",
        )
        start_ts = int(bounds_rows[0]["start_ts"]) if bounds_rows and bounds_rows[0].get("start_ts") is not None else 0
        end_ts = int(bounds_rows[0]["end_ts"]) if bounds_rows and bounds_rows[0].get("end_ts") is not None else 0
        trace_dur_ms = round1(bounds_rows[0]["dur_ms"]) if bounds_rows and bounds_rows[0].get("dur_ms") else 0.0

        # 2. Resolve target process UPID
        pkg = (package_name or "").strip()
        target_upids = []
        resolved_pkg = pkg
        if pkg:
            p_rows, _ = safe_query(
                tp,
                f"SELECT upid, pid, name FROM process WHERE name = {sql_str(pkg)} OR name LIKE {sql_str(pkg + ':%')} ORDER BY (name = {sql_str(pkg)}) DESC, upid DESC",
            )
            if p_rows:
                target_upids = [int(r["upid"]) for r in p_rows]
                resolved_pkg = p_rows[0]["name"]

        # Fallback: pick busiest non-system app process with frames or slices if package wasn't specified
        if not target_upids and not pkg:
            fb_rows, _ = safe_query(
                tp,
                """
                SELECT p.upid, p.name, COUNT(*) AS cnt
                FROM actual_frame_timeline_slice a
                JOIN process p USING(upid)
                WHERE p.name IS NOT NULL
                  AND p.name NOT IN ('surfaceflinger', 'com.android.systemui', 'system_server')
                  AND p.name LIKE '%.%'
                GROUP BY p.upid, p.name
                ORDER BY cnt DESC
                LIMIT 1
                """,
            )
            if fb_rows:
                target_upids = [int(fb_rows[0]["upid"])]
                resolved_pkg = fb_rows[0]["name"]

        upid_csv = ",".join(str(u) for u in target_upids)
        pkg_filter_proc = f"upid IN ({upid_csv})" if upid_csv else "1=1"
        pkg_filter_p = f"p.upid IN ({upid_csv})" if upid_csv else "1=1"

        # 3. Startup Analysis (android.startup.startups + breakdowns + fallback slice detection)
        startup_info = {
            "detected": False,
            "count": 0,
            "startupType": None,
            "ttidMs": None,
            "durWithoutTrampolineMs": None,
            "breakdowns": [],
            "keySlices": [],
        }
        startup_where = f"WHERE package = {sql_str(resolved_pkg)}" if resolved_pkg else ""
        st_rows, _ = safe_query(
            tp,
            f"""
            INCLUDE PERFETTO MODULE android.startup.startups;
            SELECT startup_id, ts, ts_end, dur / 1e6 AS dur_ms,
                   dur_without_trampoline / 1e6 AS dur_no_tramp_ms,
                   package, startup_type
            FROM android_startups
            {startup_where}
            ORDER BY ts ASC
            LIMIT 5
            """,
        )
        if st_rows:
            first_st = st_rows[0]
            sid = int(first_st["startup_id"])
            startup_info["detected"] = True
            startup_info["count"] = len(st_rows)
            startup_info["startupType"] = first_st.get("startup_type") or "cold"
            startup_info["ttidMs"] = round1(first_st.get("dur_ms") or 0)
            if first_st.get("dur_no_tramp_ms") is not None:
                startup_info["durWithoutTrampolineMs"] = round1(first_st["dur_no_tramp_ms"])

            bd_rows, _ = safe_query(
                tp,
                f"""
                INCLUDE PERFETTO MODULE android.startup.startup_breakdowns;
                SELECT reason, ROUND(SUM(dur) / 1e6, 1) AS total_ms
                FROM android_startup_opinionated_breakdown
                WHERE startup_id = {sid}
                GROUP BY reason
                ORDER BY total_ms DESC
                LIMIT 8
                """,
            )
            ttid_denom = max(1.0, startup_info["ttidMs"] or 1.0)
            startup_info["breakdowns"] = [
                {
                    "reason": str(r["reason"]),
                    "ms": round1(r["total_ms"]),
                    "pct": round1((float(r["total_ms"] or 0) / ttid_denom) * 100.0),
                }
                for r in bd_rows
                if float(r.get("total_ms") or 0) >= 1.0
            ]

        # Key startup & React Native init slices (useful both alongside android_startups and as fallback)
        if upid_csv:
            key_sl_rows, _ = safe_query(
                tp,
                f"""
                SELECT s.name, COUNT(*) AS cnt,
                       ROUND(SUM(s.dur) / 1e6, 1) AS total_ms,
                       ROUND(MAX(s.dur) / 1e6, 1) AS max_ms,
                       ROUND((MIN(s.ts) - {start_ts}) / 1e6, 1) AS first_rel_ms
                FROM slice s
                JOIN thread_track tt ON s.track_id = tt.id
                JOIN thread t ON tt.utid = t.utid
                WHERE t.upid IN ({upid_csv}) AND s.dur > 0
                  AND (
                    s.name IN ('bindApplication', 'activityStart', 'activityResume', 'inflate', 'OpenDexFilesFromOat', 'VerifyClass', 'SoLoader.init')
                    OR s.name LIKE 'Choreographer#doFrame%'
                    OR s.name LIKE '%ReactInstance%'
                    OR s.name LIKE '%Hermes%'
                    OR s.name LIKE '%CatalystInstance%'
                    OR s.name LIKE '%dlopen%'
                    OR s.name LIKE '%Application.onCreate%'
                  )
                GROUP BY s.name
                ORDER BY total_ms DESC
                LIMIT 10
                """,
            )
            startup_info["keySlices"] = [
                {
                    "name": str(r["name"])[:96],
                    "count": int(r["cnt"]),
                    "totalMs": round1(r["total_ms"]),
                    "maxMs": round1(r["max_ms"]),
                    "firstTsRelMs": round1(r["first_rel_ms"]),
                }
                for r in key_sl_rows
            ]

            # Fallback TTID estimate if android_startups missed a hot/warm launch
            if not startup_info["detected"]:
                fb_st, _ = safe_query(
                    tp,
                    f"""
                    SELECT MIN(CASE WHEN s.name IN ('bindApplication', 'activityStart', 'activityResume') THEN s.ts END) AS s_ts,
                           MIN(CASE WHEN s.name LIKE 'Choreographer#doFrame%' THEN s.ts + s.dur END) AS first_frame_end
                    FROM slice s
                    JOIN thread_track tt ON s.track_id = tt.id
                    JOIN thread t ON tt.utid = t.utid
                    WHERE t.upid IN ({upid_csv}) AND t.is_main_thread = 1 AND s.dur > 0
                    """,
                )
                if fb_st and fb_st[0].get("s_ts") and fb_st[0].get("first_frame_end"):
                    est_ms = (int(fb_st[0]["first_frame_end"]) - int(fb_st[0]["s_ts"])) / 1e6
                    if 10.0 <= est_ms <= 20000.0:
                        startup_info["detected"] = True
                        startup_info["startupType"] = "estimated"
                        startup_info["ttidMs"] = round1(est_ms)

        # 4. Frame Timeline & Jank Analysis (SurfaceFlinger FrameTimeline)
        ft_rows, _ = safe_query(
            tp,
            f"""
            SELECT a.id, a.ts, a.dur / 1e6 AS dur_ms,
                   a.present_type, a.on_time_finish, a.gpu_composition,
                   a.jank_type, a.jank_tag, a.layer_name, a.upid
            FROM actual_frame_timeline_slice a
            WHERE {pkg_filter_proc.replace('upid', 'a.upid')}
              AND a.dur > 0
              AND a.present_type != 'Dropped Frame'
            ORDER BY a.ts ASC
            """,
        )
        # Also include Dropped Frame count if present
        drop_rows, _ = safe_query(
            tp,
            f"""
            SELECT COUNT(*) AS cnt
            FROM actual_frame_timeline_slice a
            WHERE {pkg_filter_proc.replace('upid', 'a.upid')}
              AND a.present_type = 'Dropped Frame'
            """,
        )
        dropped_frames = int(drop_rows[0]["cnt"]) if drop_rows else 0

        durs = sorted(float(r["dur_ms"]) for r in ft_rows if r.get("dur_ms") is not None)
        total_frames = len(ft_rows) + dropped_frames
        janky_rows = []
        app_jank = 0
        sf_jank = 0
        deadline_missed = 0
        buffer_stuffing = 0
        gpu_comp = 0

        for r in ft_rows:
            jt = str(r.get("jank_type") or "None")
            jtag = str(r.get("jank_tag") or "")
            if r.get("gpu_composition"):
                gpu_comp += 1
            is_jank = (jt not in ("", "None", "No Jank")) or (jtag not in ("", "None", "No Jank", "Self Jank") and "Jank" in jtag)
            if is_jank or r.get("on_time_finish") == 0:
                janky_rows.append(r)
                if "App Deadline Missed" in jt or "App" in jtag:
                    app_jank += 1
                if "SurfaceFlinger" in jt or "SurfaceFlinger" in jtag or "Display HAL" in jt:
                    sf_jank += 1
                if "Deadline Missed" in jt:
                    deadline_missed += 1
                if "Buffer Stuffing" in jt:
                    buffer_stuffing += 1

        janky_count = len(janky_rows) + dropped_frames
        janky_pct = round1((janky_count / total_frames) * 100.0) if total_frames > 0 else 0.0

        # Active rendering FPS (frames / active span between first and last frame)
        eff_fps = 0.0
        if len(ft_rows) >= 2:
            span_s = max(0.2, (int(ft_rows[-1]["ts"]) - int(ft_rows[0]["ts"])) / 1e9)
            eff_fps = round1(min(120.0, len(ft_rows) / span_s))

        # Correlate Top 5 Worst Janky Frames back to Main / Render / RN JS slices!
        worst_frames = []
        worst_candidates = sorted(
            janky_rows,
            key=lambda r: (
                0 if str(r.get("jank_type") or "None") not in ("", "None", "No Jank") else 1,
                -float(r.get("dur_ms") or 0),
            ),
        )[:5]
        for wf in worst_candidates:
            w_ts = int(wf["ts"])
            w_dur_ns = int(float(wf["dur_ms"]) * 1e6)
            w_end = w_ts + max(w_dur_ns, 16_000_000)
            w_upid = int(wf["upid"]) if wf.get("upid") is not None else (target_upids[0] if target_upids else None)
            top_main = None
            top_render = None
            top_rn = None
            if w_upid is not None:
                sl_rows, _ = safe_query(
                    tp,
                    f"""
                    SELECT s.name, ROUND(s.dur / 1e6, 1) AS dur_ms, t.name AS tname, t.is_main_thread
                    FROM slice s
                    JOIN thread_track tt ON s.track_id = tt.id
                    JOIN thread t ON tt.utid = t.utid
                    WHERE t.upid = {w_upid}
                      AND s.dur >= 2000000
                      AND s.ts <= {w_end}
                      AND (s.ts + s.dur) >= {w_ts - 8000000}
                    ORDER BY s.dur DESC
                    LIMIT 30
                    """,
                )
                main_wrapper = None
                for sr in sl_rows:
                    tn = str(sr.get("tname") or "")
                    sname = str(sr["name"])
                    entry = f"{sname[:64]} ({round1(sr['dur_ms'])}ms)"
                    if sr.get("is_main_thread") == 1:
                        is_wrapper = (
                            sname.startswith("Choreographer#doFrame")
                            or sname == "traversal"
                            or sname.startswith("Looper.dispatchMessage")
                        )
                        if is_wrapper:
                            if not main_wrapper:
                                main_wrapper = entry
                        elif not top_main:
                            top_main = entry
                    elif "RenderThread" in tn and not top_render:
                        top_render = entry
                    elif any(k in tn.lower() for k in ("mqt_js", "hermes", "jsexecutor", "worklet")) and not top_rn:
                        top_rn = entry
                if not top_main:
                    top_main = main_wrapper
            worst_frames.append(
                {
                    "tsRelMs": round1((w_ts - start_ts) / 1e6),
                    "durMs": round1(wf["dur_ms"]),
                    "jankType": str(wf.get("jank_type") or "Jank"),
                    "jankTag": str(wf.get("jank_tag") or ""),
                    "topMainSlice": top_main,
                    "topRenderSlice": top_render,
                    "topRnSlice": top_rn,
                }
            )

        frames_info = {
            "totalFrames": total_frames,
            "jankyFrames": janky_count,
            "droppedFrames": dropped_frames,
            "jankyPct": janky_pct,
            "appJankFrames": app_jank,
            "sfJankFrames": sf_jank,
            "deadlineMissedFrames": deadline_missed,
            "bufferStuffingFrames": buffer_stuffing,
            "gpuCompFrames": gpu_comp,
            "fps": eff_fps,
            "p50Ms": round1(percentile(durs, 50)),
            "p90Ms": round1(percentile(durs, 90)),
            "p95Ms": round1(percentile(durs, 95)),
            "p99Ms": round1(percentile(durs, 99)),
            "maxMs": round1(durs[-1]) if durs else 0.0,
            "avgMs": round1(sum(durs) / len(durs)) if durs else 0.0,
            "worstFrames": worst_frames,
        }

        # 5. Thread Stalls, RN JS, Binder IPC, ART GC, Lock Contention, Scheduling States
        main_slow = []
        rn_slow = []
        rn_detected = False
        main_binder = []
        lock_contention = []
        gc_pauses = {"count": 0, "totalMs": 0.0, "maxMs": 0.0}
        thread_states = {}

        if upid_csv:
            # 5a. Main thread slow slices (> 16.6ms)
            ms_rows, _ = safe_query(
                tp,
                f"""
                SELECT s.name, COUNT(*) AS cnt,
                       ROUND(MAX(s.dur) / 1e6, 1) AS max_ms,
                       ROUND(SUM(s.dur) / 1e6, 1) AS total_ms,
                       ROUND(AVG(s.dur) / 1e6, 1) AS avg_ms,
                       ROUND((MIN(s.ts) - {start_ts}) / 1e6, 1) AS first_rel_ms
                FROM slice s
                JOIN thread_track tt ON s.track_id = tt.id
                JOIN thread t ON tt.utid = t.utid
                WHERE t.upid IN ({upid_csv}) AND t.is_main_thread = 1 AND s.dur >= 16600000
                GROUP BY s.name
                ORDER BY max_ms DESC
                LIMIT 10
                """,
            )
            main_slow = [
                {
                    "name": str(r["name"])[:88],
                    "count": int(r["cnt"]),
                    "maxMs": round1(r["max_ms"]),
                    "totalMs": round1(r["total_ms"]),
                    "avgMs": round1(r["avg_ms"]),
                    "firstTsRelMs": round1(r["first_rel_ms"]),
                }
                for r in ms_rows
            ]

            # 5b. React Native JS / Hermes / Worklet threads
            rn_thr_rows, _ = safe_query(
                tp,
                f"""
                SELECT utid, name FROM thread
                WHERE upid IN ({upid_csv})
                  AND (LOWER(name) LIKE '%mqt_js%' OR LOWER(name) LIKE '%hermes%' OR LOWER(name) LIKE '%jsexecutor%' OR LOWER(name) LIKE '%worklet%' OR LOWER(name) LIKE '%mqt_native%')
                """,
            )
            rn_detected = len(rn_thr_rows) > 0
            if rn_detected:
                rn_utids = ",".join(str(int(r["utid"])) for r in rn_thr_rows)
                rn_rows, _ = safe_query(
                    tp,
                    f"""
                    SELECT s.name, t.name AS tname, COUNT(*) AS cnt,
                           ROUND(MAX(s.dur) / 1e6, 1) AS max_ms,
                           ROUND(SUM(s.dur) / 1e6, 1) AS total_ms,
                           ROUND((MIN(s.ts) - {start_ts}) / 1e6, 1) AS first_rel_ms
                    FROM slice s
                    JOIN thread_track tt ON s.track_id = tt.id
                    JOIN thread t ON tt.utid = t.utid
                    WHERE t.utid IN ({rn_utids}) AND s.dur >= 8000000
                    GROUP BY s.name, t.name
                    ORDER BY total_ms DESC
                    LIMIT 8
                    """,
                )
                rn_slow = [
                    {
                        "name": str(r["name"])[:88],
                        "thread": str(r["tname"]),
                        "count": int(r["cnt"]),
                        "maxMs": round1(r["max_ms"]),
                        "totalMs": round1(r["total_ms"]),
                        "firstTsRelMs": round1(r["first_rel_ms"]),
                    }
                    for r in rn_rows
                ]

            # 5c. Blocking Synchronous Binder IPC on Main Thread
            bd_rows, _ = safe_query(
                tp,
                f"""
                INCLUDE PERFETTO MODULE android.binder;
                SELECT COALESCE(aidl_name, interface || '#' || method_name, 'binder_txn') AS call_name,
                       server_process,
                       COUNT(*) AS cnt,
                       ROUND(MAX(client_dur) / 1e6, 1) AS max_ms,
                       ROUND(SUM(client_dur) / 1e6, 1) AS total_ms
                FROM android_binder_txns
                WHERE client_upid IN ({upid_csv}) AND is_main_thread = 1 AND client_dur >= 4000000
                GROUP BY call_name, server_process
                ORDER BY total_ms DESC
                LIMIT 8
                """,
            )
            main_binder = [
                {
                    "name": str(r["call_name"])[:88],
                    "server": str(r.get("server_process") or ""),
                    "count": int(r["cnt"]),
                    "maxMs": round1(r["max_ms"]),
                    "totalMs": round1(r["total_ms"]),
                }
                for r in bd_rows
            ]

            # 5d. ART Monitor / Lock Contention
            lc_rows, _ = safe_query(
                tp,
                f"""
                INCLUDE PERFETTO MODULE android.monitor_contention;
                SELECT short_blocked_method, short_blocking_method, blocking_thread_name,
                       COUNT(*) AS cnt,
                       ROUND(SUM(dur) / 1e6, 1) AS total_ms,
                       ROUND(MAX(dur) / 1e6, 1) AS max_ms
                FROM android_monitor_contention
                WHERE upid IN ({upid_csv}) AND dur >= 2000000
                GROUP BY short_blocked_method, short_blocking_method, blocking_thread_name
                ORDER BY total_ms DESC
                LIMIT 6
                """,
            )
            lock_contention = [
                {
                    "blockedMethod": str(r.get("short_blocked_method") or "")[:72],
                    "blockingMethod": str(r.get("short_blocking_method") or "")[:72],
                    "blockingThread": str(r.get("blocking_thread_name") or ""),
                    "count": int(r["cnt"]),
                    "totalMs": round1(r["total_ms"]),
                    "maxMs": round1(r["max_ms"]),
                }
                for r in lc_rows
            ]

            # 5e. ART GC Pauses
            gc_rows, _ = safe_query(
                tp,
                f"""
                SELECT COUNT(*) AS cnt,
                       ROUND(COALESCE(SUM(s.dur), 0) / 1e6, 1) AS total_ms,
                       ROUND(COALESCE(MAX(s.dur), 0) / 1e6, 1) AS max_ms
                FROM slice s
                JOIN thread_track tt ON s.track_id = tt.id
                JOIN thread t ON tt.utid = t.utid
                WHERE t.upid IN ({upid_csv}) AND s.dur > 0
                  AND (
                    s.name LIKE '%GC%'
                    OR s.name LIKE 'HeapTaskDaemon%'
                    OR s.name LIKE '%Concurrent copying%'
                    OR s.name LIKE '%WaitForGcToComplete%'
                  )
                """,
            )
            if gc_rows and int(gc_rows[0]["cnt"] or 0) > 0:
                gc_pauses = {
                    "count": int(gc_rows[0]["cnt"]),
                    "totalMs": round1(gc_rows[0]["total_ms"]),
                    "maxMs": round1(gc_rows[0]["max_ms"]),
                }

            # 5f. Main Thread & RN JS Scheduling States (Running vs Runnable starvation vs Uninterruptible I/O)
            ts_rows, _ = safe_query(
                tp,
                f"""
                SELECT CASE WHEN t.is_main_thread = 1 THEN 'main' ELSE 'rn_js' END AS role,
                       ts.state,
                       ROUND(SUM(ts.dur) / 1e6, 1) AS total_ms
                FROM thread_state ts
                JOIN thread t USING(utid)
                WHERE t.upid IN ({upid_csv})
                  AND (t.is_main_thread = 1 OR LOWER(t.name) LIKE '%mqt_js%' OR LOWER(t.name) LIKE '%hermes%')
                  AND ts.dur > 0
                GROUP BY role, ts.state
                """,
            )
            by_role = {}
            for r in ts_rows:
                role = r["role"]
                by_role.setdefault(role, {"runningMs": 0.0, "runnableMs": 0.0, "ioWaitMs": 0.0, "sleepingMs": 0.0})
                st = str(r.get("state") or "")
                ms = float(r.get("total_ms") or 0)
                if st == "Running":
                    by_role[role]["runningMs"] += ms
                elif st in ("R", "R+"):
                    by_role[role]["runnableMs"] += ms
                elif st.startswith("D"):
                    by_role[role]["ioWaitMs"] += ms
                else:
                    by_role[role]["sleepingMs"] += ms
            for role, d in by_role.items():
                active = d["runningMs"] + d["runnableMs"] + d["ioWaitMs"]
                thread_states[role] = {
                    "runningMs": round1(d["runningMs"]),
                    "runnableMs": round1(d["runnableMs"]),
                    "ioWaitMs": round1(d["ioWaitMs"]),
                    "sleepingMs": round1(d["sleepingMs"]),
                    "runnablePctOfActive": round1((d["runnableMs"] / active) * 100.0) if active > 0 else 0.0,
                }

        # 6. Memory RSS / Swap from android.memory.process
        mem_info = {
            "peakRssMB": 0.0,
            "peakAnonMB": 0.0,
            "peakFileMB": 0.0,
            "peakSwapMB": 0.0,
            "startRssMB": 0.0,
            "endRssMB": 0.0,
            "deltaRssMB": 0.0,
        }
        if upid_csv:
            mem_rows, _ = safe_query(
                tp,
                f"""
                INCLUDE PERFETTO MODULE android.memory.process;
                SELECT ts,
                       rss / 1048576.0 AS rss_mb,
                       anon_rss / 1048576.0 AS anon_mb,
                       file_rss / 1048576.0 AS file_mb,
                       swap / 1048576.0 AS swap_mb
                FROM memory_rss_and_swap_per_process
                WHERE upid IN ({upid_csv}) AND rss IS NOT NULL
                ORDER BY ts ASC
                """,
            )
            if mem_rows:
                rss_vals = [float(r["rss_mb"] or 0) for r in mem_rows]
                mem_info = {
                    "peakRssMB": round1(max(rss_vals)),
                    "peakAnonMB": round1(max(float(r["anon_mb"] or 0) for r in mem_rows)),
                    "peakFileMB": round1(max(float(r["file_mb"] or 0) for r in mem_rows)),
                    "peakSwapMB": round1(max(float(r["swap_mb"] or 0) for r in mem_rows)),
                    "startRssMB": round1(rss_vals[0]),
                    "endRssMB": round1(rss_vals[-1]),
                    "deltaRssMB": round1(rss_vals[-1] - rss_vals[0]),
                }

        # 7. Synthesize Top Ranked Bottlenecks (actionable for both human & AI)
        bottlenecks = []
        if startup_info["detected"] and startup_info["ttidMs"] is not None:
            limit = float(budgets.get("maxStartupMs", 1000))
            if startup_info["ttidMs"] > limit:
                top_bd = startup_info["breakdowns"][0] if startup_info["breakdowns"] else None
                extra = f" Top phase: {top_bd['reason']} ({top_bd['ms']}ms)." if top_bd else ""
                bottlenecks.append(
                    {
                        "severity": "error" if startup_info["ttidMs"] > limit * 1.4 else "warn",
                        "category": "startup",
                        "title": f"Slow {startup_info['startupType']} startup ({startup_info['ttidMs']}ms TTID)",
                        "detail": f"Exceeded {limit:.0f}ms startup budget.{extra}",
                        "tsRelMs": 0.0,
                    }
                )

        if frames_info["totalFrames"] >= 5 and (frames_info["jankyPct"] >= float(budgets.get("maxJankPct", 5)) or frames_info["p95Ms"] > float(budgets.get("maxP95Ms", 16.6))):
            wf0 = worst_frames[0] if worst_frames else None
            cause = ""
            if wf0:
                culprit = wf0.get("topMainSlice") or wf0.get("topRnSlice") or wf0.get("topRenderSlice") or wf0.get("jankType")
                cause = f" Worst frame {wf0['durMs']}ms @ {wf0['tsRelMs']}ms ({culprit})."
            bottlenecks.append(
                {
                    "severity": "error" if frames_info["jankyPct"] >= 15 or frames_info["p95Ms"] >= 33.3 else "warn",
                    "category": "jank",
                    "title": f"Frame Jank {frames_info['jankyPct']}% · P95 {frames_info['p95Ms']}ms ({frames_info['jankyFrames']}/{frames_info['totalFrames']} frames)",
                    "detail": f"App deadline missed: {frames_info['appJankFrames']}, SurfaceFlinger: {frames_info['sfJankFrames']}.{cause}",
                    "tsRelMs": wf0["tsRelMs"] if wf0 else 0.0,
                }
            )

        if main_slow:
            s0 = main_slow[0]
            if s0["maxMs"] >= float(budgets.get("maxMainStallMs", 32)):
                bottlenecks.append(
                    {
                        "severity": "error" if s0["maxMs"] >= 80 else "warn",
                        "category": "stall",
                        "title": f"Main Thread Stall: {s0['name']} ({s0['maxMs']}ms max)",
                        "detail": f"Occurred {s0['count']}× (total {s0['totalMs']}ms, avg {s0['avgMs']}ms) on UI thread.",
                        "tsRelMs": s0["firstTsRelMs"],
                    }
                )

        if rn_slow:
            r0 = rn_slow[0]
            bottlenecks.append(
                {
                    "severity": "error" if r0["maxMs"] >= 50 else "warn",
                    "category": "rn_js",
                    "title": f"React Native JS Busy: {r0['name']} ({r0['maxMs']}ms max)",
                    "detail": f"Thread {r0['thread']} spent {r0['totalMs']}ms across {r0['count']}× calls.",
                    "tsRelMs": r0["firstTsRelMs"],
                }
            )

        binder_total = round1(sum(b["totalMs"] for b in main_binder))
        if main_binder and (main_binder[0]["maxMs"] >= 10 or binder_total >= 25):
            b0 = main_binder[0]
            bottlenecks.append(
                {
                    "severity": "warn",
                    "category": "binder",
                    "title": f"Sync Binder IPC on Main Thread ({binder_total}ms total)",
                    "detail": f"Slowest: {b0['name']} → {b0['server']} ({b0['maxMs']}ms max, {b0['count']}×).",
                    "tsRelMs": 0.0,
                }
            )

        if lock_contention and lock_contention[0]["totalMs"] >= 10:
            l0 = lock_contention[0]
            bottlenecks.append(
                {
                    "severity": "warn",
                    "category": "lock",
                    "title": f"Lock Contention ({l0['totalMs']}ms blocked)",
                    "detail": f"{l0['blockedMethod']} blocked by {l0['blockingThread']} ({l0['blockingMethod']}).",
                    "tsRelMs": 0.0,
                }
            )

        if gc_pauses["maxMs"] >= 16 or gc_pauses["totalMs"] >= 40:
            bottlenecks.append(
                {
                    "severity": "warn",
                    "category": "gc",
                    "title": f"ART GC Pressure ({gc_pauses['count']}× · {gc_pauses['totalMs']}ms total)",
                    "detail": f"Max single GC slice: {gc_pauses['maxMs']}ms. Reduce short-lived allocations during scrolling/startup.",
                    "tsRelMs": 0.0,
                }
            )

        main_sched = thread_states.get("main")
        if main_sched and main_sched["runnableMs"] >= 40 and main_sched["runnablePctOfActive"] >= 25:
            bottlenecks.append(
                {
                    "severity": "warn",
                    "category": "sched",
                    "title": f"CPU Scheduling Contention ({main_sched['runnablePctOfActive']}% Runnable)",
                    "detail": f"Main thread waited {main_sched['runnableMs']}ms for CPU vs {main_sched['runningMs']}ms running (thermal throttle or background threads).",
                    "tsRelMs": 0.0,
                }
            )

        # 8. Performance Budget Evaluation
        checks = []
        if budgets.get("maxStartupMs") is not None and startup_info["ttidMs"] is not None:
            lim = float(budgets["maxStartupMs"])
            checks.append({"metric": "ttidMs", "label": "Startup TTID", "actual": startup_info["ttidMs"], "limit": lim, "unit": "ms", "passed": startup_info["ttidMs"] <= lim})
        if budgets.get("maxJankPct") is not None and frames_info["totalFrames"] > 0:
            lim = float(budgets["maxJankPct"])
            checks.append({"metric": "jankyPct", "label": "Janky Frames", "actual": frames_info["jankyPct"], "limit": lim, "unit": "%", "passed": frames_info["jankyPct"] <= lim})
        if budgets.get("maxP95Ms") is not None and frames_info["totalFrames"] > 0:
            lim = float(budgets["maxP95Ms"])
            checks.append({"metric": "p95Ms", "label": "P95 Frame Time", "actual": frames_info["p95Ms"], "limit": lim, "unit": "ms", "passed": frames_info["p95Ms"] <= lim})
        if budgets.get("maxMainStallMs") is not None and main_slow:
            lim = float(budgets["maxMainStallMs"])
            checks.append({"metric": "mainStallMaxMs", "label": "Max Main Stall", "actual": main_slow[0]["maxMs"], "limit": lim, "unit": "ms", "passed": main_slow[0]["maxMs"] <= lim})

        failed = [c for c in checks if not c["passed"]]
        budget_status = "fail" if failed else ("warn" if any(b["severity"] in ("error", "warn") for b in bottlenecks) else "pass")

        return {
            "ok": True,
            "available": True,
            "engine": "perfetto_trace_processor",
            "tracePath": trace_path,
            "traceDurationMs": trace_dur_ms,
            "packageName": resolved_pkg or pkg or "System",
            "startup": startup_info,
            "frames": frames_info,
            "stalls": {
                "mainThreadSlowSlices": main_slow,
                "mainStallMaxMs": main_slow[0]["maxMs"] if main_slow else 0.0,
                "rnDetected": rn_detected,
                "rnJsSlowSlices": rn_slow,
                "mainThreadBinder": main_binder,
                "binderMainTotalMs": binder_total,
                "lockContention": lock_contention,
                "gcPauses": gc_pauses,
                "threadStates": thread_states,
            },
            "memory": mem_info,
            "bottlenecks": bottlenecks[:6],
            "budget": {
                "status": budget_status,
                "checks": checks,
            },
        }
    except Exception as e:
        return {
            "ok": False,
            "available": True,
            "error": f"{e}",
            "traceback": traceback.format_exc()[-600:],
        }
    finally:
        if tp is not None:
            try:
                tp.close()
            except Exception:
                pass


def main():
    parser = argparse.ArgumentParser(description="Analyze a .perfetto-trace via PerfettoSQL TraceProcessor")
    parser.add_argument("trace_path", help="Path to .perfetto-trace file")
    parser.add_argument("--package", default="", help="Target Android package name")
    parser.add_argument("--budgets", default="{}", help="JSON object of budget limits")
    args = parser.parse_args()

    try:
        budgets = json.loads(args.budgets) if args.budgets else {}
    except Exception:
        budgets = {}

    result = analyze_trace(args.trace_path, package_name=args.package, budgets=budgets)
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    sys.stdout.flush()


if __name__ == "__main__":
    main()
