#import <Foundation/Foundation.h>
#import <AVFoundation/AVFoundation.h>
#import <CoreMedia/CoreMedia.h>
#import <CoreVideo/CoreVideo.h>
#import <IOSurface/IOSurface.h>
#import <VideoToolbox/VideoToolbox.h>
#import <dlfcn.h>
#import <mach/mach_time.h>
#import <objc/message.h>
#import <objc/runtime.h>
#import <os/lock.h>
#import <stdatomic.h>
#import <signal.h>
#import <sys/uio.h>
#import <unistd.h>

#import <FBControlCore/FBControlCore.h>
#import <FBSimulatorControl/FBSimulatorControl.h>

// =============================================================================
// Binary Video Packet Header (17 bytes):
//   [0..3]  uint32 BE payloadLength
//   [4]     uint8 flags: bit0=keyframe, bit1=avcC config
//   [5..6]  uint16 BE encodedWidth
//   [7..8]  uint16 BE encodedHeight
//   [9..16] uint64 BE timestampUs
// =============================================================================
static const uint8_t FLAG_KEYFRAME = 0x01;
static const uint8_t FLAG_CONFIG   = 0x02;

// IndigoHID wire format (from SimulatorKit / Apple Simulator.app, Xcode 26)
#pragma pack(push, 4)
typedef struct {
  uint32_t field1;       // 0x00
  uint32_t field2;       // 0x04
  uint32_t eventMask;    // 0x08
  double   xRatio;       // 0x0C
  double   yRatio;       // 0x14
  double   field6;       // 0x1C
  double   field7;       // 0x24
  double   field8;       // 0x2C
  uint32_t range;        // 0x34
  uint32_t touch;        // 0x38
  uint32_t field11;      // 0x3C
  uint32_t field12;      // 0x40
  uint32_t field13;      // 0x44
  double   field14;      // 0x48
  double   field15;      // 0x50
  double   field16;      // 0x58
  double   field17;      // 0x60
  double   field18;      // 0x68
} IndigoTouch;           // size = 0x70

typedef struct {
  uint32_t eventKind;    // 0x00 (0x0B for touch, 0x02 for button)
  uint64_t timestamp;    // 0x04 mach_absolute_time()
  uint32_t field3;       // 0x0C
  union {
    IndigoTouch touch;   // 0x10..0x7F
    uint8_t pad[0x80];   // 0x10..0x8F (matches IndigoGameController union size)
  } event;
} IndigoPayload;         // size = 0x90

typedef struct {
  uint8_t       machHeader[0x18]; // 0x00..0x17
  uint32_t      innerSize;        // 0x18
  uint8_t       eventType;        // 0x1C (1=button, 2=single-touch, 3=multi-touch)
  uint8_t       _pad[3];          // 0x1D..0x1F
  IndigoPayload payload;          // 0x20..0xAF
} IndigoMessage;                  // size = 0xB0
#pragma pack(pop)

_Static_assert(sizeof(IndigoTouch) == 0x70, "IndigoTouch size mismatch");
_Static_assert(sizeof(IndigoPayload) == 0x90, "IndigoPayload size mismatch");
_Static_assert(sizeof(IndigoMessage) == 0xB0, "IndigoMessage size mismatch");

static const uint32_t kIndigoMouseTarget = 0x32;
static const uint32_t kIndigoButtonTargetHardware = 0x33;
static const uint8_t  kIndigoEventTypeTouch = 0x02;
static const size_t   kIndigoSecondPayloadWireOffset = 0xC0;
static const size_t   kIndigoThirdPayloadWireOffset  = 0x160;

// IndigoHIDMessageForMouseNSEvent eventType values
static const NSUInteger kIndigoDirectionDown = 1; // ButtonEventTypeDown (used for DOWN and MOVE)
static const NSUInteger kIndigoDirectionUp   = 2; // ButtonEventTypeUp   (used for UP)

typedef void *(*IndigoMouseFn)(CGPoint *pt1, CGPoint *pt2, uint32_t target, NSUInteger eventType, CGSize screenSize, uint32_t edge);
typedef void *(*IndigoButtonFn)(int32_t source, int32_t op, int32_t target);
typedef void *(*IndigoHIDArbitraryFn)(int32_t target, uint32_t usagePage, uint32_t usage, int32_t op);
typedef void *(*IndigoKeyboardFn)(int32_t keyCode, int32_t op);

@protocol SimLegacyHIDClientProto <NSObject>
- (nullable instancetype)initWithDevice:(nonnull id)device error:(NSError * _Nullable * _Nullable)error;
- (void)sendWithMessage:(nonnull void *)message
           freeWhenDone:(BOOL)freeWhenDone
        completionQueue:(nullable dispatch_queue_t)queue
             completion:(nullable void (^)(NSError * _Nullable error))completion;
@end

static atomic_bool g_running = true;
static atomic_bool g_forceKeyframe = true;
static atomic_int  g_targetFps = 60;
static os_unfair_lock g_writeLock = OS_UNFAIR_LOCK_INIT;

static void handleSignal(int sig) {
  (void)sig;
  atomic_store(&g_running, false);
}

static BOOL writeAllVec(int fd, struct iovec *iov, int iovcnt) {
  int idx = 0;
  while (idx < iovcnt) {
    ssize_t n = writev(fd, iov + idx, iovcnt - idx);
    if (n < 0) {
      if (errno == EINTR) continue;
      return NO;
    }
    if (n == 0) return NO;
    size_t rem = (size_t)n;
    while (idx < iovcnt && rem >= iov[idx].iov_len) {
      rem -= iov[idx].iov_len;
      idx++;
    }
    if (idx < iovcnt && rem > 0) {
      iov[idx].iov_base = (uint8_t *)iov[idx].iov_base + rem;
      iov[idx].iov_len -= rem;
    }
  }
  return YES;
}

static BOOL emitPacket(uint8_t flags, uint16_t width, uint16_t height, uint64_t tsUs, const uint8_t *payload, uint32_t payloadLen) {
  uint8_t hdr[17];
  hdr[0] = (uint8_t)((payloadLen >> 24) & 0xFF);
  hdr[1] = (uint8_t)((payloadLen >> 16) & 0xFF);
  hdr[2] = (uint8_t)((payloadLen >> 8) & 0xFF);
  hdr[3] = (uint8_t)(payloadLen & 0xFF);
  hdr[4] = flags;
  hdr[5] = (uint8_t)((width >> 8) & 0xFF);
  hdr[6] = (uint8_t)(width & 0xFF);
  hdr[7] = (uint8_t)((height >> 8) & 0xFF);
  hdr[8] = (uint8_t)(height & 0xFF);
  for (int i = 0; i < 8; i++) {
    hdr[9 + i] = (uint8_t)((tsUs >> (56 - i * 8)) & 0xFF);
  }

  struct iovec iov[2];
  iov[0].iov_base = hdr;
  iov[0].iov_len = sizeof(hdr);
  int count = 1;
  if (payloadLen > 0) {
    iov[1].iov_base = (void *)payload;
    iov[1].iov_len = payloadLen;
    count = 2;
  }

  os_unfair_lock_lock(&g_writeLock);
  BOOL ok = writeAllVec(STDOUT_FILENO, iov, count);
  os_unfair_lock_unlock(&g_writeLock);
  if (!ok) {
    atomic_store(&g_running, false);
  }
  return ok;
}

// =============================================================================
// Real-Time IndigoHID Touch & Hardware Input Controller
// Injects live touch DOWN / DRAG / UP, two-finger pinch/zoom, edge swipes,
// buttons, and keys directly into SimulatorKit's SimDeviceLegacyHIDClient.
// =============================================================================
@interface LiveHIDController : NSObject
- (nullable instancetype)initWithSimDevice:(nonnull id)simDevice;
- (void)sendTouch1Phase:(char)phase rx:(double)rx ry:(double)ry edge:(uint32_t)edge rotation:(int)rotation;
- (void)sendTouch2Phase:(char)phase rx1:(double)rx1 ry1:(double)ry1 rx2:(double)rx2 ry2:(double)ry2 rotation:(int)rotation;
- (void)sendButtonSource:(int32_t)source op:(int32_t)op;
- (void)sendHIDUsagePage:(uint32_t)page usage:(uint32_t)usage op:(int32_t)op;
- (BOOL)sendHIDUsagePageSync:(uint32_t)page usage:(uint32_t)usage op:(int32_t)op;
- (BOOL)sendButtonSourceSync:(int32_t)source op:(int32_t)op;
- (void)sendKeyCode:(int32_t)keyCode op:(int32_t)op;
@end

@implementation LiveHIDController {
  id<SimLegacyHIDClientProto> _hidClient;
  dispatch_queue_t _hidQueue;
  IndigoMouseFn _mouseFn;
  IndigoButtonFn _buttonFn;
  IndigoHIDArbitraryFn _hidArbFn;
  IndigoKeyboardFn _keyboardFn;
}

- (nullable instancetype)initWithSimDevice:(nonnull id)simDevice {
  self = [super init];
  if (!self) return nil;

  void *simKit = dlopen("/Applications/Xcode.app/Contents/Developer/Library/PrivateFrameworks/SimulatorKit.framework/SimulatorKit", RTLD_LAZY);
  if (!simKit) {
    fprintf(stderr, "[sim-streamer] HID: SimulatorKit dlopen failed\n");
    return nil;
  }
  _mouseFn = (IndigoMouseFn)dlsym(simKit, "IndigoHIDMessageForMouseNSEvent");
  _buttonFn = (IndigoButtonFn)dlsym(simKit, "IndigoHIDMessageForButton");
  _hidArbFn = (IndigoHIDArbitraryFn)dlsym(simKit, "IndigoHIDMessageForHIDArbitrary");
  _keyboardFn = (IndigoKeyboardFn)dlsym(simKit, "IndigoHIDMessageForKeyboardArbitrary");

  Class clientCls = objc_getClass("_TtC12SimulatorKit24SimDeviceLegacyHIDClient");
  if (!clientCls) {
    clientCls = objc_getClass("SimulatorKit.SimDeviceLegacyHIDClient");
  }
  if (!clientCls || !_mouseFn) {
    fprintf(stderr, "[sim-streamer] HID: SimDeviceLegacyHIDClient or mouseFn missing\n");
    return nil;
  }

  NSError *err = nil;
  id client = [(id<SimLegacyHIDClientProto>)[clientCls alloc] initWithDevice:simDevice error:&err];
  if (!client) {
    fprintf(stderr, "[sim-streamer] HID: initWithDevice failed: %s\n", err.localizedDescription.UTF8String);
    return nil;
  }

  _hidClient = client;
  dispatch_queue_attr_t attr = dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0);
  _hidQueue = dispatch_queue_create("com.antigravity.sim.hid", attr);
  fprintf(stderr, "[sim-streamer] Live IndigoHID touch ready\n");
  return self;
}

static inline double clamp01(double v) {
  return v < 0.0 ? 0.0 : (v > 1.0 ? 1.0 : v);
}

static inline CGPoint unrotateRatio(double rx, double ry, int rotation) {
  double x = clamp01(rx);
  double y = clamp01(ry);
  int r = ((rotation % 360) + 360) % 360;
  // `rotation` is clockwise degrees needed to turn the native portrait framebuffer upright.
  // Inverse maps upright screen (rx, ry) back into native portrait digitizer coordinates.
  switch (r) {
    case 90:  return CGPointMake(y, 1.0 - x);
    case 180: return CGPointMake(1.0 - x, 1.0 - y);
    case 270: return CGPointMake(1.0 - y, x);
    default:  return CGPointMake(x, y);
  }
}

static inline uint32_t unrotateEdge(uint32_t edge, int rotation) {
  if (edge == 0) return 0;
  // 1=top, 2=left, 3=bottom, 4=right
  // Inverse of clockwise rotation cycles counter-clockwise: top(1) -> left(2) -> bottom(3) -> right(4)
  static const uint32_t ring[4] = {1, 2, 3, 4};
  int idx = -1;
  for (int i = 0; i < 4; i++) {
    if (ring[i] == edge) { idx = i; break; }
  }
  if (idx < 0) return 0;
  int steps = (((rotation % 360) + 360) % 360) / 90;
  return ring[(idx + steps) % 4];
}

static inline NSUInteger directionForPhase(char phase) {
  return (phase == 'u') ? kIndigoDirectionUp : kIndigoDirectionDown;
}

- (void)sendRawMessage:(void *)msg {
  if (!msg || !_hidClient) {
    if (msg) free(msg);
    return;
  }
  @try {
    [_hidClient sendWithMessage:msg freeWhenDone:YES completionQueue:_hidQueue completion:^(NSError * _Nullable err) {
      if (err) {
        fprintf(stderr, "[sim-streamer] HID send error: %s\n", err.localizedDescription.UTF8String);
      }
    }];
  } @catch (NSException *ex) {
    fprintf(stderr, "[sim-streamer] HID exception: %s\n", ex.reason.UTF8String);
  }
}

- (BOOL)sendRawMessageSync:(void *)msg {
  if (!msg || !_hidClient) {
    if (msg) free(msg);
    return NO;
  }
  __block BOOL ok = YES;
  dispatch_semaphore_t sem = dispatch_semaphore_create(0);
  @try {
    [_hidClient sendWithMessage:msg freeWhenDone:YES completionQueue:_hidQueue completion:^(NSError * _Nullable err) {
      if (err) {
        fprintf(stderr, "[sim-streamer] HID send error: %s\n", err.localizedDescription.UTF8String);
        ok = NO;
      }
      dispatch_semaphore_signal(sem);
    }];
  } @catch (NSException *ex) {
    fprintf(stderr, "[sim-streamer] HID exception: %s\n", ex.reason.UTF8String);
    return NO;
  }
  dispatch_semaphore_wait(sem, dispatch_time(DISPATCH_TIME_NOW, 2LL * NSEC_PER_SEC));
  return ok;
}

- (void)sendTouch1Phase:(char)phase rx:(double)rx ry:(double)ry edge:(uint32_t)edge rotation:(int)rotation {
  if (!_hidClient || !_mouseFn) return;
  CGPoint pt = unrotateRatio(rx, ry, rotation);
  uint32_t physEdge = unrotateEdge(edge, rotation);
  NSUInteger dir = directionForPhase(phase);

  // Called directly on the serial stdin control thread — zero extra queue bounce!
  CGPoint p = pt;
  IndigoMessage *source = (IndigoMessage *)_mouseFn(&p, NULL, kIndigoMouseTarget, dir, CGSizeMake(1.0, 1.0), physEdge);
  if (!source) return;
  source->payload.event.touch.xRatio = pt.x;
  source->payload.event.touch.yRatio = pt.y;
  if (phase == 'm') {
    // Preserve upper edge-swipe flags while signaling Position-moved (0x4) like native Simulator.app
    source->payload.event.touch.eventMask = (source->payload.event.touch.eventMask & ~0x3FU) | 0x04U;
  }

  const size_t msgSize = sizeof(IndigoMessage) + sizeof(IndigoPayload); // 0xB0 + 0x90 = 0x140
  uint8_t *dest = (uint8_t *)calloc(1, msgSize);
  if (!dest) {
    free(source);
    return;
  }

  IndigoMessage *msg = (IndigoMessage *)dest;
  msg->innerSize = (uint32_t)sizeof(IndigoPayload); // 0x90
  msg->eventType = kIndigoEventTypeTouch;           // 0x02
  msg->payload.eventKind = 0x0000000B;
  msg->payload.timestamp = mach_absolute_time();
  memcpy(&msg->payload.event.touch, &source->payload.event.touch, sizeof(IndigoTouch));
  free(source);

  // Duplicate payload 1 (at 0x20) into payload 2 (at 0xB0) and mark contact indices
  IndigoPayload *second = (IndigoPayload *)(dest + 0x20 + sizeof(IndigoPayload));
  memcpy(second, &msg->payload, sizeof(IndigoPayload));
  second->event.touch.field1 = 1;
  second->event.touch.field2 = 2;

  [self sendRawMessage:dest];
}

- (void)sendTouch2Phase:(char)phase rx1:(double)rx1 ry1:(double)ry1 rx2:(double)rx2 ry2:(double)ry2 rotation:(int)rotation {
  if (!_hidClient || !_mouseFn) return;
  CGPoint p1 = unrotateRatio(rx1, ry1, rotation);
  CGPoint p2 = unrotateRatio(rx2, ry2, rotation);
  NSUInteger dir = directionForPhase(phase);

  CGPoint c1 = p1;
  CGPoint c2 = p2;
  IndigoMessage *msg = (IndigoMessage *)_mouseFn(&c1, &c2, kIndigoMouseTarget, dir, CGSizeMake(1.0, 1.0), 0);
  if (!msg) return;
  uint8_t *bytes = (uint8_t *)msg;
  msg->payload.event.touch.xRatio = p1.x;
  msg->payload.event.touch.yRatio = p1.y;
  IndigoPayload *digitizer = (IndigoPayload *)(bytes + kIndigoSecondPayloadWireOffset);
  digitizer->event.touch.xRatio = p1.x;
  digitizer->event.touch.yRatio = p1.y;
  IndigoPayload *finger2 = (IndigoPayload *)(bytes + kIndigoThirdPayloadWireOffset);
  finger2->event.touch.xRatio = p2.x;
  finger2->event.touch.yRatio = p2.y;
  if (phase == 'm') {
    msg->payload.event.touch.eventMask = (msg->payload.event.touch.eventMask & ~0x3FU) | 0x04U;
    digitizer->event.touch.eventMask = (digitizer->event.touch.eventMask & ~0x3FU) | 0x04U;
    finger2->event.touch.eventMask = (finger2->event.touch.eventMask & ~0x3FU) | 0x04U;
  }
  [self sendRawMessage:msg];
}

- (void)sendButtonSource:(int32_t)source op:(int32_t)op {
  if (!_hidClient || !_buttonFn) return;
  // SimulatorKit IndigoHIDButtonOp: 1 = Down, 2 = Up (accept legacy 0 as Up)
  int32_t normOp = (op == 1) ? 1 : 2;
  void *msg = _buttonFn(source, normOp, (int32_t)kIndigoButtonTargetHardware);
  [self sendRawMessage:msg];
}

- (BOOL)sendButtonSourceSync:(int32_t)source op:(int32_t)op {
  if (!_hidClient || !_buttonFn) return NO;
  int32_t normOp = (op == 1) ? 1 : 2;
  void *msg = _buttonFn(source, normOp, (int32_t)kIndigoButtonTargetHardware);
  return [self sendRawMessageSync:msg];
}

- (void)sendHIDUsagePage:(uint32_t)page usage:(uint32_t)usage op:(int32_t)op {
  if (!_hidClient || !_hidArbFn) return;
  // SimulatorKit uses SimDeviceScreen.buttonTarget (0x33) and op 1=Down, 2=Up
  int32_t normOp = (op == 1) ? 1 : 2;
  void *msg = _hidArbFn((int32_t)kIndigoButtonTargetHardware, page, usage, normOp);
  [self sendRawMessage:msg];
}

- (BOOL)sendHIDUsagePageSync:(uint32_t)page usage:(uint32_t)usage op:(int32_t)op {
  if (!_hidClient || !_hidArbFn) return NO;
  int32_t normOp = (op == 1) ? 1 : 2;
  void *msg = _hidArbFn((int32_t)kIndigoButtonTargetHardware, page, usage, normOp);
  return [self sendRawMessageSync:msg];
}

- (void)sendKeyCode:(int32_t)keyCode op:(int32_t)op {
  if (!_hidClient || !_keyboardFn) return;
  void *msg = _keyboardFn(keyCode, op);
  [self sendRawMessage:msg];
}

@end

// =============================================================================
// Damage-Driven Ultra-Low-Latency Framebuffer + VideoToolbox H.264 Stream Session
// =============================================================================
@interface SimStreamSession : NSObject <FBFramebufferConsumer>
@property (nonatomic, assign) double scale;
@property (nonatomic, assign) int32_t bitrate;
@property (nonatomic, assign) uint64_t startNs;
@property (nonatomic, assign) int32_t encWidth;
@property (nonatomic, assign) int32_t encHeight;
@property (nonatomic, assign) size_t lastSurfaceWidth;
@property (nonatomic, assign) size_t lastSurfaceHeight;
@property (nonatomic, assign) VTCompressionSessionRef compressionSession;
@property (nonatomic, strong) NSData *lastAvcC;
@property (nonatomic, assign) BOOL sentConfig;
@property (nonatomic, assign) uint64_t encodedFrames;
@property (nonatomic, assign) uint64_t damageEvents;
@property (nonatomic, strong) dispatch_queue_t encQueue;
@property (nonatomic, strong) dispatch_source_t keepaliveTimer;
@property (nonatomic, strong) dispatch_source_t trailingTimer;
- (void)requestImmediateEncode:(BOOL)forceKeyframe;
@end

@implementation SimStreamSession {
  os_unfair_lock _surfaceLock;
  IOSurfaceRef _currentSurface;
  uint64_t _lastEncodeNs;
  uint64_t _lastDamageNs;
  BOOL _trailingArmed;
  BOOL _pendingDamage;
  atomic_int _inFlightEncodes;
  int _warmupRemaining;
}

- (instancetype)init {
  self = [super init];
  if (self) {
    _surfaceLock = OS_UNFAIR_LOCK_INIT;
    _currentSurface = NULL;
    _scale = 0.55;
    _bitrate = 8000000;
    _startNs = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    _warmupRemaining = 4;
    atomic_init(&_inFlightEncodes, 0);
  }
  return self;
}

- (void)dealloc {
  [self teardownEncoder];
  os_unfair_lock_lock(&_surfaceLock);
  if (_currentSurface) {
    CFRelease(_currentSurface);
    _currentSurface = NULL;
  }
  os_unfair_lock_unlock(&_surfaceLock);
}

- (void)setSurface:(IOSurface *)surface {
  IOSurfaceRef ref = (__bridge IOSurfaceRef)surface;
  os_unfair_lock_lock(&_surfaceLock);
  if (_currentSurface != ref) {
    if (_currentSurface) CFRelease(_currentSurface);
    _currentSurface = ref ? (IOSurfaceRef)CFRetain(ref) : NULL;
  }
  os_unfair_lock_unlock(&_surfaceLock);
}

- (IOSurfaceRef)copyCurrentSurface {
  os_unfair_lock_lock(&_surfaceLock);
  IOSurfaceRef ref = _currentSurface ? (IOSurfaceRef)CFRetain(_currentSurface) : NULL;
  os_unfair_lock_unlock(&_surfaceLock);
  return ref;
}

- (void)didChangeIOSurface:(IOSurface * _Nullable)surface {
  [self setSurface:surface];
  [self requestImmediateEncode:YES];
}

- (void)didReceiveDamageRect {
  _damageEvents++;
  [self requestImmediateEncode:NO];
}

- (void)scheduleEncodeOnQueueWithForceKey:(BOOL)forceKey {
  if (!atomic_load(&g_running)) return;
  uint64_t nowNs = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
  _lastDamageNs = nowNs;

  if (forceKey) {
    atomic_store(&g_forceKeyframe, true);
    _trailingArmed = NO;
    _pendingDamage = NO;
    [self encodeNow:nowNs];
    return;
  }

  // Never stack multiple frames inside VideoToolbox — wait for in-flight encode (~3.4ms)
  // to finish and immediately encode the freshest IOSurface!
  if (atomic_load(&_inFlightEncodes) > 0) {
    _pendingDamage = YES;
    return;
  }

  int fps = atomic_load(&g_targetFps);
  // Allow 15% VSync jitter headroom on 30/60 FPS modes (e.g. ~14.1ms @ 60fps) so
  // Simulator 60Hz damage rects arriving slightly early never slip to trailingTimer;
  // keep a 4ms floor at 120 FPS for immediate partial+main damage encoding.
  uint64_t minIntervalNs = (fps >= 100)
      ? 4000000ULL
      : (1000000000ULL * 85ULL) / (100ULL * (uint64_t)MAX(15, fps));
  uint64_t elapsed = (nowNs > _lastEncodeNs) ? (nowNs - _lastEncodeNs) : minIntervalNs;

  if (elapsed >= minIntervalNs) {
    _trailingArmed = NO;
    _pendingDamage = NO;
    [self encodeNow:nowNs];
  } else if (!_trailingArmed && _trailingTimer) {
    _trailingArmed = YES;
    uint64_t waitNs = minIntervalNs - elapsed;
    dispatch_source_set_timer(_trailingTimer, dispatch_time(DISPATCH_TIME_NOW, (int64_t)waitNs), DISPATCH_TIME_FOREVER, 0);
  }
}

- (void)onEncodeCompleted {
  int rem = atomic_fetch_sub(&_inFlightEncodes, 1) - 1;
  if (rem < 0) atomic_store(&_inFlightEncodes, 0);
  if (!_encQueue || !atomic_load(&g_running)) return;
  dispatch_async(_encQueue, ^{
    @autoreleasepool {
      if (self->_pendingDamage) {
        self->_pendingDamage = NO;
        [self scheduleEncodeOnQueueWithForceKey:NO];
      }
    }
  });
}

- (void)requestImmediateEncode:(BOOL)forceKeyframe {
  if (!_encQueue || !atomic_load(&g_running)) return;
  dispatch_async(_encQueue, ^{
    @autoreleasepool {
      [self scheduleEncodeOnQueueWithForceKey:forceKeyframe];
    }
  });
}

- (void)keepaliveTick {
  if (!atomic_load(&g_running)) return;
  uint64_t nowNs = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);

  // Pre-warm the Apple Silicon hardware encoder pipeline with 4 rapid startup frames
  // so the very first user interaction encodes+decodes in ~4ms instead of cold-start 45ms.
  if (_warmupRemaining > 0) {
    _warmupRemaining--;
    [self encodeNow:nowNs];
    return;
  }

  // Idle heartbeat: only emit a keepalive frame every 500ms when completely static,
  // avoiding flooding the browser WebCodecs VideoDecoder with redundant frames!
  uint64_t sinceLastEncode = (nowNs > _lastEncodeNs) ? (nowNs - _lastEncodeNs) : 0;
  if (sinceLastEncode >= 500000000ULL || atomic_load(&g_forceKeyframe)) {
    [self encodeNow:nowNs];
  }
}

- (void)trailingTick {
  if (!atomic_load(&g_running)) return;
  if (_trailingArmed) {
    _trailingArmed = NO;
    [self encodeNow:clock_gettime_nsec_np(CLOCK_UPTIME_RAW)];
  }
}

static void vtOutputCallback(
    void *outputCallbackRefCon,
    void *sourceFrameRefCon,
    OSStatus status,
    VTEncodeInfoFlags infoFlags,
    CMSampleBufferRef sampleBuffer) {
  (void)sourceFrameRefCon;
  (void)infoFlags;
  SimStreamSession *session = (__bridge SimStreamSession *)outputCallbackRefCon;
  if (status != noErr || !sampleBuffer || !CMSampleBufferDataIsReady(sampleBuffer)) {
    [session onEncodeCompleted];
    return;
  }
  if (!atomic_load(&g_running)) {
    [session onEncodeCompleted];
    return;
  }

  BOOL isKeyframe = YES;
  CFArrayRef attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, false);
  if (attachments && CFArrayGetCount(attachments) > 0) {
    CFDictionaryRef dict = (CFDictionaryRef)CFArrayGetValueAtIndex(attachments, 0);
    if (dict) {
      CFBooleanRef notSync = (CFBooleanRef)CFDictionaryGetValue(dict, kCMSampleAttachmentKey_NotSync);
      if (notSync && CFBooleanGetValue(notSync)) {
        isKeyframe = NO;
      }
    }
  }

  CMTime pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer);
  uint64_t tsUs = 0;
  if (CMTIME_IS_VALID(pts) && pts.timescale > 0) {
    double secs = CMTimeGetSeconds(pts);
    if (secs > 0) tsUs = (uint64_t)(secs * 1000000.0);
  }

  CMFormatDescriptionRef fmtDesc = CMSampleBufferGetFormatDescription(sampleBuffer);
  if (fmtDesc && (isKeyframe || !session.sentConfig)) {
    CFDictionaryRef atoms = (CFDictionaryRef)CMFormatDescriptionGetExtension(
        fmtDesc, kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms);
    if (atoms) {
      CFDataRef avcC = (CFDataRef)CFDictionaryGetValue(atoms, CFSTR("avcC"));
      if (avcC) {
        NSData *avcData = (__bridge NSData *)avcC;
        if (!session.sentConfig || ![avcData isEqualToData:session.lastAvcC] || isKeyframe) {
          session.lastAvcC = [avcData copy];
          session.sentConfig = YES;
          emitPacket(FLAG_CONFIG, (uint16_t)session.encWidth, (uint16_t)session.encHeight, tsUs,
                     (const uint8_t *)avcData.bytes, (uint32_t)avcData.length);
        }
      }
    }
  }

  CMBlockBufferRef blockBuf = CMSampleBufferGetDataBuffer(sampleBuffer);
  if (!blockBuf) {
    [session onEncodeCompleted];
    return;
  }

  size_t totalLength = 0;
  char *dataPointer = NULL;
  OSStatus err = CMBlockBufferGetDataPointer(blockBuf, 0, NULL, &totalLength, &dataPointer);
  if (err == kCMBlockBufferNoErr && dataPointer && totalLength > 0) {
    emitPacket(isKeyframe ? FLAG_KEYFRAME : 0, (uint16_t)session.encWidth, (uint16_t)session.encHeight,
               tsUs, (const uint8_t *)dataPointer, (uint32_t)totalLength);
    session.encodedFrames++;
  } else {
    size_t len = CMBlockBufferGetDataLength(blockBuf);
    if (len > 0) {
      NSMutableData *contiguous = [NSMutableData dataWithLength:len];
      if (CMBlockBufferCopyDataBytes(blockBuf, 0, len, contiguous.mutableBytes) == kCMBlockBufferNoErr) {
        emitPacket(isKeyframe ? FLAG_KEYFRAME : 0, (uint16_t)session.encWidth, (uint16_t)session.encHeight,
                   tsUs, (const uint8_t *)contiguous.bytes, (uint32_t)len);
        session.encodedFrames++;
      }
    }
  }
  [session onEncodeCompleted];
}

- (void)teardownEncoder {
  if (_compressionSession) {
    VTCompressionSessionInvalidate(_compressionSession);
    CFRelease(_compressionSession);
    _compressionSession = NULL;
  }
  _sentConfig = NO;
  _lastAvcC = nil;
  _pendingDamage = NO;
  atomic_store(&_inFlightEncodes, 0);
}

- (BOOL)setupEncoderForWidth:(size_t)srcW height:(size_t)srcH fps:(int)fps {
  [self teardownEncoder];

  int32_t outW = (int32_t)llround((double)srcW * _scale);
  int32_t outH = (int32_t)llround((double)srcH * _scale);
  outW = MAX(64, outW & ~1);
  outH = MAX(64, outH & ~1);

  _encWidth = outW;
  _encHeight = outH;
  _lastSurfaceWidth = srcW;
  _lastSurfaceHeight = srcH;

  NSDictionary *encoderSpec = @{
    (__bridge NSString *)kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: @YES,
    (__bridge NSString *)kVTVideoEncoderSpecification_EnableLowLatencyRateControl: @YES,
  };

  VTCompressionSessionRef session = NULL;
  OSStatus status = VTCompressionSessionCreate(
      kCFAllocatorDefault,
      outW,
      outH,
      kCMVideoCodecType_H264,
      (__bridge CFDictionaryRef)encoderSpec,
      NULL,
      NULL,
      vtOutputCallback,
      (__bridge void *)self,
      &session);

  if (status != noErr || !session) {
    fprintf(stderr, "[sim-streamer] VTCompressionSessionCreate failed: %d\n", (int)status);
    return NO;
  }

  // ConstrainedHigh + EnableLowLatencyRateControl emits VUI bitstream_restriction
  // with max_num_reorder_frames=0 so Apple VTDecompressionSession & Chromium WebCodecs
  // decode every frame 1-in 1-out with ZERO reorder buffering (~3.2ms enc + 0.8ms dec).
  VTSessionSetProperty(session, kVTCompressionPropertyKey_RealTime, kCFBooleanTrue);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_AllowFrameReordering, kCFBooleanFalse);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, kCFBooleanTrue);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_ProfileLevel, kVTProfileLevel_H264_ConstrainedHigh_AutoLevel);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_H264EntropyMode, kVTH264EntropyMode_CABAC);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_MoreFramesBeforeStart, kCFBooleanFalse);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_MoreFramesAfterEnd, kCFBooleanFalse);

  CFNumberRef fpsNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &fps);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_ExpectedFrameRate, fpsNum);
  CFRelease(fpsNum);

  int keyInterval = MAX(60, fps * 3);
  CFNumberRef keyNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &keyInterval);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_MaxKeyFrameInterval, keyNum);
  CFRelease(keyNum);

  float keyDur = 3.0f;
  CFNumberRef keyDurNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberFloatType, &keyDur);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, keyDurNum);
  CFRelease(keyDurNum);

  int32_t targetBitrate = _bitrate > 0 ? _bitrate : (fps >= 100 ? 10000000 : 7000000);
  CFNumberRef brNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt32Type, &targetBitrate);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_AverageBitRate, brNum);
  CFRelease(brNum);

  int zeroDelay = 0;
  CFNumberRef delayNum = CFNumberCreate(kCFAllocatorDefault, kCFNumberIntType, &zeroDelay);
  VTSessionSetProperty(session, kVTCompressionPropertyKey_MaxFrameDelayCount, delayNum);
  CFRelease(delayNum);

  VTCompressionSessionPrepareToEncodeFrames(session);
  _compressionSession = session;
  _warmupRemaining = 4;
  atomic_store(&g_forceKeyframe, true);

  fprintf(stderr, "[sim-streamer] Ultra-low-latency encoder ready: %zux%zu -> %dx%d @ %dfps (%d bps, ConstrainedHigh, 0-reorder)\n",
          srcW, srcH, outW, outH, fps, targetBitrate);
  return YES;
}

- (void)encodeNow:(uint64_t)nowNs {
  if (!atomic_load(&g_running)) return;

  IOSurfaceRef surface = [self copyCurrentSurface];
  if (!surface) return;

  size_t w = IOSurfaceGetWidth(surface);
  size_t h = IOSurfaceGetHeight(surface);
  if (w == 0 || h == 0) {
    CFRelease(surface);
    return;
  }

  int fps = atomic_load(&g_targetFps);
  if (!_compressionSession || w != _lastSurfaceWidth || h != _lastSurfaceHeight) {
    if (![self setupEncoderForWidth:w height:h fps:fps]) {
      CFRelease(surface);
      return;
    }
  }

  CVPixelBufferRef pixelBuffer = NULL;
  CVReturn cvErr = CVPixelBufferCreateWithIOSurface(kCFAllocatorDefault, surface, NULL, &pixelBuffer);
  CFRelease(surface);
  if (cvErr != kCVReturnSuccess || !pixelBuffer) {
    return;
  }

  _lastEncodeNs = nowNs;
  uint64_t elapsedNs = nowNs - _startNs;
  CMTime pts = CMTimeMake((int64_t)(elapsedNs / 1000ULL), 1000000);
  CMTime duration = CMTimeMake(1000000 / MAX(1, fps), 1000000);

  CFDictionaryRef frameProps = NULL;
  if (atomic_exchange(&g_forceKeyframe, false)) {
    const void *keys[] = { kVTEncodeFrameOptionKey_ForceKeyFrame };
    const void *vals[] = { kCFBooleanTrue };
    frameProps = CFDictionaryCreate(kCFAllocatorDefault, keys, vals, 1,
                                    &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
  }

  VTEncodeInfoFlags flagsOut = 0;
  atomic_fetch_add(&_inFlightEncodes, 1);
  OSStatus encStatus = VTCompressionSessionEncodeFrame(
      _compressionSession,
      pixelBuffer,
      pts,
      duration,
      frameProps,
      NULL,
      &flagsOut);

  if (frameProps) CFRelease(frameProps);
  CVPixelBufferRelease(pixelBuffer);

  if (encStatus != noErr) {
    int rem = atomic_fetch_sub(&_inFlightEncodes, 1) - 1;
    if (rem < 0) atomic_store(&_inFlightEncodes, 0);
    if (encStatus != kVTInvalidSessionErr) {
      fprintf(stderr, "[sim-streamer] encode err: %d\n", (int)encStatus);
    }
  }
}

- (void)updateTimerCadence:(int)fps {
  int clamped = MAX(15, MIN(120, fps));
  atomic_store(&g_targetFps, clamped);
  if (_lastSurfaceWidth > 0 && _lastSurfaceHeight > 0) {
    [self setupEncoderForWidth:_lastSurfaceWidth height:_lastSurfaceHeight fps:clamped];
    [self encodeNow:clock_gettime_nsec_np(CLOCK_UPTIME_RAW)];
  } else {
    atomic_store(&g_forceKeyframe, true);
  }
}

@end

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    signal(SIGINT, handleSignal);
    signal(SIGTERM, handleSignal);
    signal(SIGPIPE, SIG_IGN);

    setvbuf(stdin, NULL, _IONBF, 0);
    setvbuf(stderr, NULL, _IOLBF, 0);

    NSString *udid = nil;
    int fps = 60;
    double scale = 0.55;
    int32_t bitrate = 0;
    BOOL oneShotHid = NO;
    BOOL oneShotHidOp = NO;
    BOOL oneShotBtn = NO;
    uint32_t hidPage = 0, hidUsage = 0;
    int32_t btnSource = 0, hidOp = 1, holdMs = 60;

    for (int i = 1; i < argc; i++) {
      if (strcmp(argv[i], "--udid") == 0 && i + 1 < argc) {
        udid = [NSString stringWithUTF8String:argv[++i]];
      } else if (strcmp(argv[i], "--fps") == 0 && i + 1 < argc) {
        fps = atoi(argv[++i]);
      } else if (strcmp(argv[i], "--scale") == 0 && i + 1 < argc) {
        scale = atof(argv[++i]);
      } else if (strcmp(argv[i], "--bitrate") == 0 && i + 1 < argc) {
        bitrate = atoi(argv[++i]);
      } else if (strcmp(argv[i], "--hid") == 0 && i + 3 < argc) {
        oneShotHid = YES;
        hidPage = (uint32_t)strtoul(argv[++i], NULL, 0);
        hidUsage = (uint32_t)strtoul(argv[++i], NULL, 0);
        holdMs = atoi(argv[++i]);
      } else if (strcmp(argv[i], "--hid-op") == 0 && i + 3 < argc) {
        oneShotHidOp = YES;
        hidPage = (uint32_t)strtoul(argv[++i], NULL, 0);
        hidUsage = (uint32_t)strtoul(argv[++i], NULL, 0);
        hidOp = atoi(argv[++i]);
      } else if (strcmp(argv[i], "--btn") == 0 && i + 2 < argc) {
        oneShotBtn = YES;
        btnSource = atoi(argv[++i]);
        holdMs = atoi(argv[++i]);
      }
    }

    if (!udid) {
      fprintf(stderr, "Usage: sim-streamer --udid <UDID> [--fps 60|120] [--scale 0.65] [--bitrate 8000000]\n");
      return 2;
    }

    fps = MAX(15, MIN(120, fps));
    scale = MAX(0.25, MIN(1.0, scale));
    atomic_store(&g_targetFps, fps);

    NSError *err = nil;
    id<FBControlCoreLogger> logger = [FBControlCoreLoggerFactory systemLoggerWritingToStderr:NO withDebugLogging:NO];

    if (![FBSimulatorControlFrameworkLoader.xcodeFrameworks loadPrivateFrameworks:logger error:&err]) {
      fprintf(stderr, "[sim-streamer] Failed to load Xcode private frameworks: %s\n",
              err.localizedDescription.UTF8String);
      return 1;
    }

    FBSimulatorControlConfiguration *cfg =
        [FBSimulatorControlConfiguration configurationWithDeviceSetPath:nil logger:logger reporter:nil];
    FBSimulatorControl *control = [FBSimulatorControl withConfiguration:cfg error:&err];
    if (!control) {
      fprintf(stderr, "[sim-streamer] Failed to init FBSimulatorControl: %s\n",
              err.localizedDescription.UTF8String);
      return 1;
    }

    FBSimulator *sim = [control.set simulatorWithUDID:udid];
    if (!sim) {
      fprintf(stderr, "[sim-streamer] Simulator not found: %s\n", udid.UTF8String);
      return 1;
    }

    if (oneShotHid || oneShotHidOp || oneShotBtn) {
      LiveHIDController *hid = [[LiveHIDController alloc] initWithSimDevice:sim.device];
      if (!hid) {
        fprintf(stderr, "[sim-streamer] Failed to initialize LiveHIDController\n");
        return 1;
      }
      int clampedHold = MAX(15, MIN(5000, holdMs));
      BOOL ok = NO;
      if (oneShotHid) {
        ok = [hid sendHIDUsagePageSync:hidPage usage:hidUsage op:1];
        usleep((useconds_t)clampedHold * 1000);
        ok = [hid sendHIDUsagePageSync:hidPage usage:hidUsage op:2] && ok;
      } else if (oneShotHidOp) {
        ok = [hid sendHIDUsagePageSync:hidPage usage:hidUsage op:hidOp];
      } else if (oneShotBtn) {
        ok = [hid sendButtonSourceSync:btnSource op:1];
        usleep((useconds_t)clampedHold * 1000);
        ok = [hid sendButtonSourceSync:btnSource op:2] && ok;
      }
      return ok ? 0 : 1;
    }

    FBFramebuffer *fb = [FBFramebuffer mainScreenSurfaceForSimulator:sim logger:logger error:&err];
    if (!fb) {
      fprintf(stderr, "[sim-streamer] Failed to attach framebuffer: %s\n",
              err.localizedDescription.UTF8String);
      return 1;
    }

    LiveHIDController *hid = [[LiveHIDController alloc] initWithSimDevice:sim.device];

    SimStreamSession *session = [[SimStreamSession alloc] init];
    session.scale = scale;
    session.bitrate = bitrate;

    dispatch_queue_attr_t highAttr = dispatch_queue_attr_make_with_qos_class(
        DISPATCH_QUEUE_SERIAL, QOS_CLASS_USER_INTERACTIVE, 0);
    dispatch_queue_t fbQueue = dispatch_queue_create("com.antigravity.sim.fb", highAttr);
    dispatch_queue_t encQueue = dispatch_queue_create("com.antigravity.sim.encode", highAttr);
    session.encQueue = encQueue;

    dispatch_source_t trailingTimer = dispatch_source_create(
        DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, encQueue);
    session.trailingTimer = trailingTimer;
    dispatch_source_set_timer(trailingTimer, DISPATCH_TIME_FOREVER, DISPATCH_TIME_FOREVER, 0);
    dispatch_source_set_event_handler(trailingTimer, ^{
      @autoreleasepool {
        [session trailingTick];
      }
    });
    dispatch_resume(trailingTimer);

    dispatch_source_t keepaliveTimer = dispatch_source_create(
        DISPATCH_SOURCE_TYPE_TIMER, 0, DISPATCH_TIMER_STRICT, encQueue);
    session.keepaliveTimer = keepaliveTimer;
    // 25ms tick drives 4 rapid warmup frames right at startup, then drops to 2Hz idle keepalive
    dispatch_source_set_timer(keepaliveTimer, dispatch_time(DISPATCH_TIME_NOW, 0), 25000000ULL, 0);
    dispatch_source_set_event_handler(keepaliveTimer, ^{
      @autoreleasepool {
        [session keepaliveTick];
      }
    });
    dispatch_resume(keepaliveTimer);

    IOSurface *initial = [fb attachConsumer:session onQueue:fbQueue];
    if (initial) {
      [session setSurface:initial];
      [session requestImmediateEncode:YES];
    } else if (fb.currentSurface) {
      [session setSurface:fb.currentSurface];
      [session requestImmediateEncode:YES];
    }

    // Real-time stdin control channel (unbuffered, QOS_CLASS_USER_INTERACTIVE):
    //   t1 <d|m|u> <rx> <ry> [edge=0..4] [rot=0|90|180|270]
    //   t2 <d|m|u> <rx1> <ry1> <rx2> <ry2> [rot=0|90|180|270]
    //   btn <source> <1|0>
    //   hid <page> <usage> <1|0>
    //   key <keycode> <1|0>
    //   fps <N>
    //   keyframe
    //   quit
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INTERACTIVE, 0), ^{
      char line[512];
      while (atomic_load(&g_running) && fgets(line, sizeof(line), stdin) != NULL) {
        if (line[0] == 't' && line[1] == '1' && line[2] == ' ') {
          char phase = 'm';
          double rx = 0.5, ry = 0.5;
          unsigned int edge = 0;
          int rot = 0;
          int n = sscanf(line + 3, "%c %lf %lf %u %d", &phase, &rx, &ry, &edge, &rot);
          if (n >= 3 && hid) {
            [hid sendTouch1Phase:phase rx:rx ry:ry edge:edge rotation:rot];
          }
        } else if (line[0] == 't' && line[1] == '2' && line[2] == ' ') {
          char phase = 'm';
          double rx1 = 0.4, ry1 = 0.5, rx2 = 0.6, ry2 = 0.5;
          int rot = 0;
          int n = sscanf(line + 3, "%c %lf %lf %lf %lf %d", &phase, &rx1, &ry1, &rx2, &ry2, &rot);
          if (n >= 5 && hid) {
            [hid sendTouch2Phase:phase rx1:rx1 ry1:ry1 rx2:rx2 ry2:ry2 rotation:rot];
          }
        } else if (strncmp(line, "btn ", 4) == 0) {
          int32_t src = 0, op = 1;
          if (sscanf(line + 4, "%d %d", &src, &op) == 2 && hid) {
            [hid sendButtonSource:src op:op];
          }
        } else if (strncmp(line, "hid ", 4) == 0) {
          unsigned int page = 0, usage = 0;
          int32_t op = 1;
          if (sscanf(line + 4, "%u %u %d", &page, &usage, &op) == 3 && hid) {
            [hid sendHIDUsagePage:page usage:usage op:op];
          }
        } else if (strncmp(line, "key ", 4) == 0) {
          int32_t code = 0, op = 1;
          if (sscanf(line + 4, "%d %d", &code, &op) == 2 && hid) {
            [hid sendKeyCode:code op:op];
          }
        } else if (strncmp(line, "keyframe", 8) == 0) {
          [session requestImmediateEncode:YES];
        } else if (strncmp(line, "fps ", 4) == 0) {
          int newFps = atoi(line + 4);
          if (newFps >= 15 && newFps <= 120) {
            dispatch_async(encQueue, ^{
              [session updateTimerCadence:newFps];
            });
          }
        } else if (strncmp(line, "quit", 4) == 0) {
          atomic_store(&g_running, false);
          break;
        }
      }
      atomic_store(&g_running, false);
    });

    while (atomic_load(&g_running)) {
      usleep(25000);
    }

    dispatch_source_cancel(keepaliveTimer);
    dispatch_source_cancel(trailingTimer);
    dispatch_sync(encQueue, ^{
      [session teardownEncoder];
    });
    [fb detachConsumer:session];
    fprintf(stderr, "[sim-streamer] Stopped after %llu encoded frames (damage=%llu)\n",
            (unsigned long long)session.encodedFrames,
            (unsigned long long)session.damageEvents);
  }
  return 0;
}
