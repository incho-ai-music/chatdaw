#import <AppKit/AppKit.h>
#import <AudioToolbox/AudioToolbox.h>
#import <AudioToolbox/AUCocoaUIView.h>
#import <Foundation/Foundation.h>

#include "ChatDawAUGuiBridge.h"

@interface ChatDawAUGuiSession : NSObject <NSWindowDelegate>
@property(nonatomic, assign) AudioUnit audioUnit;
@property(nonatomic, strong) NSWindow *window;
@property(nonatomic, strong) NSView *view;
@property(nonatomic, strong) NSBundle *viewBundle;
@property(nonatomic, strong) id viewFactory;
@property(nonatomic, copy) NSString *name;
@property(nonatomic, copy) NSString *effectId;
@end

static ChatDawAUGuiSession *gSession;
static NSMutableArray<ChatDawAUGuiSession *> *gRetiredSessions;

static void disposeAudioUnit(AudioUnit unit) {
    if (!unit) return;
    AudioUnitUninitialize(unit);
    AudioComponentInstanceDispose(unit);
}

static void retainRetiredSession(ChatDawAUGuiSession *session) {
    if (!session) return;
    if (!gRetiredSessions) gRetiredSessions = [NSMutableArray array];
    [gRetiredSessions addObject:session];
}

@implementation ChatDawAUGuiSession

- (void)windowWillClose:(NSNotification *)notification {
    (void)notification;
    if (gSession == self) gSession = nil;
    disposeAudioUnit(self.audioUnit);
    self.audioUnit = NULL;
    retainRetiredSession(self);
}

@end

static void writeError(char *buffer, size_t capacity, NSString *message) {
    if (!buffer || capacity == 0) return;
    const char *text = message.UTF8String ?: "AU 原生界面打开失败";
    snprintf(buffer, capacity, "%s", text);
}

static AudioComponent findComponent(uint32_t type, uint32_t subtype, uint32_t manufacturer) {
    AudioComponentDescription description = {
        .componentType = (OSType)type,
        .componentSubType = (OSType)subtype,
        .componentManufacturer = (OSType)manufacturer,
        .componentFlags = 0,
        .componentFlagsMask = 0,
    };
    return AudioComponentFindNext(NULL, &description);
}

static void runOnMain(void (^block)(void)) {
    if ([NSThread isMainThread]) {
        block();
    } else {
        dispatch_sync(dispatch_get_main_queue(), block);
    }
}

static NSArray<NSNumber *> *parameterAddresses(AudioUnit unit) {
    UInt32 size = 0;
    OSStatus infoStatus = AudioUnitGetPropertyInfo(
        unit,
        kAudioUnitProperty_ParameterList,
        kAudioUnitScope_Global,
        0,
        &size,
        NULL
    );
    if (infoStatus != noErr || size < sizeof(AudioUnitParameterID)) return @[];
    AudioUnitParameterID *ids = calloc(1, size);
    if (!ids) return @[];
    OSStatus listStatus = AudioUnitGetProperty(
        unit,
        kAudioUnitProperty_ParameterList,
        kAudioUnitScope_Global,
        0,
        ids,
        &size
    );
    if (listStatus != noErr) {
        free(ids);
        return @[];
    }
    NSMutableArray<NSNumber *> *result = [NSMutableArray array];
    NSUInteger count = size / sizeof(AudioUnitParameterID);
    for (NSUInteger index = 0; index < count; index++) {
        [result addObject:@(ids[index])];
    }
    free(ids);
    return result;
}

static NSDictionary<NSString *, NSNumber *> *currentParameters(AudioUnit unit) {
    NSMutableDictionary<NSString *, NSNumber *> *result = [NSMutableDictionary dictionary];
    for (NSNumber *addressNumber in parameterAddresses(unit)) {
        AudioUnitParameterID address = addressNumber.unsignedIntValue;
        AudioUnitParameterValue value = 0;
        OSStatus status = AudioUnitGetParameter(unit, address, kAudioUnitScope_Global, 0, &value);
        if (status == noErr) result[[NSString stringWithFormat:@"%u", address]] = @(value);
    }
    return result;
}

static NSDictionary *dictionaryFromJson(const char *json) {
    if (!json || !json[0]) return @{};
    NSData *data = [NSData dataWithBytes:json length:strlen(json)];
    id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [value isKindOfClass:[NSDictionary class]] ? value : @{};
}

static void applyParameters(AudioUnit unit, NSDictionary *parameters) {
    [parameters enumerateKeysAndObjectsUsingBlock:^(id key, id value, BOOL *stop) {
        (void)stop;
        AudioUnitParameterID address = (AudioUnitParameterID)[key integerValue];
        AudioUnitParameterValue number = [value respondsToSelector:@selector(doubleValue)]
            ? (AudioUnitParameterValue)[value doubleValue]
            : 0;
        AudioUnitSetParameter(unit, address, kAudioUnitScope_Global, 0, number, 0);
    }];
}

static NSString *jsonString(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value ?: @{} options:0 error:nil];
    return [[NSString alloc] initWithData:data ?: [NSData data] encoding:NSUTF8StringEncoding] ?: @"{}";
}

static void destroySession(BOOL closeWindow) {
    ChatDawAUGuiSession *session = gSession;
    gSession = nil;
    if (!session) return;

    [session.window setDelegate:nil];
    if (closeWindow) {
        [session.window orderOut:nil];
    }
    disposeAudioUnit(session.audioUnit);
    session.audioUnit = NULL;
    retainRetiredSession(session);
}

static NSView *createAUView(AudioUnit unit,
                            NSBundle **outBundle,
                            id *outFactory,
                            NSString **outError) {
    UInt32 dataSize = 0;
    OSStatus status = AudioUnitGetPropertyInfo(
        unit,
        kAudioUnitProperty_CocoaUI,
        kAudioUnitScope_Global,
        0,
        &dataSize,
        NULL
    );
    if (status != noErr || dataSize < sizeof(void *) * 2) {
        if (outError) *outError = [NSString stringWithFormat:@"该 AU 没有 Cocoa 原生界面（错误码 %d）", (int)status];
        return nil;
    }

    void *rawInfo = calloc(1, dataSize);
    if (!rawInfo) {
        if (outError) *outError = @"无法分配 AU 原生界面信息";
        return nil;
    }
    status = AudioUnitGetProperty(
        unit,
        kAudioUnitProperty_CocoaUI,
        kAudioUnitScope_Global,
        0,
        rawInfo,
        &dataSize
    );
    if (status != noErr) {
        free(rawInfo);
        if (outError) *outError = [NSString stringWithFormat:@"读取 AU Cocoa 界面失败（错误码 %d）", (int)status];
        return nil;
    }

    AudioUnitCocoaViewInfo *info = (AudioUnitCocoaViewInfo *)rawInfo;
    NSURL *bundleURL = (__bridge NSURL *)info->mCocoaAUViewBundleLocation;
    NSString *className = (__bridge NSString *)info->mCocoaAUViewClass[0];
    NSBundle *bundle = bundleURL ? [NSBundle bundleWithURL:bundleURL] : nil;
    if (!bundle || ![bundle load]) {
        free(rawInfo);
        if (outError) *outError = [NSString stringWithFormat:@"无法加载 AU 界面 bundle：%@", bundleURL.path ?: @"未知路径"];
        return nil;
    }

    Class viewFactoryClass = [bundle classNamed:className] ?: NSClassFromString(className);
    if (!viewFactoryClass) {
        free(rawInfo);
        if (outError) *outError = [NSString stringWithFormat:@"AU 界面类不存在：%@", className ?: @"未知类"];
        return nil;
    }

    id<AUCocoaUIBase> factory = [[viewFactoryClass alloc] init];
    if (!factory) {
        free(rawInfo);
        if (outError) *outError = @"无法创建 AU 原生界面工厂";
        return nil;
    }

    NSView *view = [factory uiViewForAudioUnit:unit withSize:NSMakeSize(960, 700)];
    free(rawInfo);
    if (!view) {
        if (outError) *outError = @"AU 原生界面工厂没有返回 NSView";
        return nil;
    }

    if (outBundle) *outBundle = bundle;
    if (outFactory) *outFactory = factory;
    return view;
}

int chatdaw_au_gui_open(uint32_t componentType,
                        uint32_t componentSubType,
                        uint32_t componentManufacturer,
                        const char *name,
                        const char *effectId,
                        const char *initialParametersJson,
                        char *errorMessage,
                        size_t errorCapacity) {
    __block int result = 0;
    __block NSString *error = nil;
    NSString *pluginName = [NSString stringWithUTF8String:name ?: "AU 插件"] ?: @"AU 插件";
    NSString *pluginEffectId = [NSString stringWithUTF8String:effectId ?: ""] ?: @"";
    NSDictionary *initialParameters = dictionaryFromJson(initialParametersJson);
    runOnMain(^{
        [NSApplication sharedApplication];
        [[NSApplication sharedApplication] setActivationPolicy:NSApplicationActivationPolicyRegular];

        if (gSession && [gSession.effectId isEqualToString:pluginEffectId]) {
            applyParameters(gSession.audioUnit, initialParameters);
            [gSession.window makeKeyAndOrderFront:nil];
            [[NSApplication sharedApplication] activateIgnoringOtherApps:YES];
            result = 1;
            return;
        }
        destroySession(YES);

        AudioComponent component = findComponent(componentType, componentSubType, componentManufacturer);
        if (!component) {
            error = @"找不到对应的 AU 组件";
            return;
        }

        AudioUnit unit = NULL;
        OSStatus status = AudioComponentInstanceNew(component, &unit);
        if (status != noErr || !unit) {
            error = [NSString stringWithFormat:@"创建 AU 实例失败（错误码 %d）", (int)status];
            return;
        }
        status = AudioUnitInitialize(unit);
        if (status != noErr) {
            AudioComponentInstanceDispose(unit);
            error = [NSString stringWithFormat:@"初始化 AU 实例失败（错误码 %d）", (int)status];
            return;
        }
        applyParameters(unit, initialParameters);

        NSBundle *viewBundle = nil;
        id viewFactory = nil;
        NSString *viewError = nil;
        NSView *view = createAUView(unit, &viewBundle, &viewFactory, &viewError);
        if (!view) {
            AudioUnitUninitialize(unit);
            AudioComponentInstanceDispose(unit);
            error = viewError ?: @"AU 没有可用原生界面";
            return;
        }

        NSSize viewSize = view.frame.size;
        if (viewSize.width < 320 || viewSize.height < 180) viewSize = NSMakeSize(960, 700);
        [view setFrame:NSMakeRect(0, 0, viewSize.width, viewSize.height)];
        NSWindow *window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, viewSize.width, viewSize.height)
                                                        styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable)
                                                          backing:NSBackingStoreBuffered
                                                            defer:NO];
        window.title = pluginName;
        window.contentView = view;
        window.minSize = NSMakeSize(320, 180);
        window.acceptsMouseMovedEvents = YES;
        window.ignoresMouseEvents = NO;
        view.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        window.delegate = nil;

        ChatDawAUGuiSession *session = [[ChatDawAUGuiSession alloc] init];
        session.audioUnit = unit;
        session.window = window;
        session.view = view;
        session.viewBundle = viewBundle;
        session.viewFactory = viewFactory;
        session.name = pluginName;
        session.effectId = pluginEffectId;
        window.delegate = session;
        gSession = session;

        [[NSApplication sharedApplication] activateIgnoringOtherApps:YES];
        [window center];
        [window makeKeyAndOrderFront:nil];
        [window makeFirstResponder:view];
        [view setNeedsDisplay:YES];
        result = 1;
    });
    if (!result) writeError(errorMessage, errorCapacity, error ?: @"AU 原生界面打开失败");
    return result;
}

int chatdaw_au_gui_close(char *errorMessage, size_t errorCapacity) {
    __block int result = 0;
    __block NSString *error = nil;
    runOnMain(^{
        if (!gSession) {
            result = 1;
            return;
        }
        destroySession(YES);
        result = 1;
    });
    if (!result) writeError(errorMessage, errorCapacity, error ?: @"AU 原生界面关闭失败");
    return result;
}

int chatdaw_au_gui_state(char *jsonBuffer, size_t bufferCapacity) {
    __block NSString *json = @"{\"open\":false,\"parameters\":{}}";
    runOnMain(^{
        if (gSession) {
            NSString *escaped = [gSession.name stringByReplacingOccurrencesOfString:@"\\" withString:@"\\\\"];
            escaped = [escaped stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""];
            NSString *effectId = [gSession.effectId stringByReplacingOccurrencesOfString:@"\\" withString:@"\\\\"];
            effectId = [effectId stringByReplacingOccurrencesOfString:@"\"" withString:@"\\\""];
            json = jsonString(@{
                @"open": @YES,
                @"name": escaped ?: @"",
                @"effectId": effectId ?: @"",
                @"parameters": currentParameters(gSession.audioUnit),
            });
        }
    });
    if (!jsonBuffer || bufferCapacity == 0) return 0;
    snprintf(jsonBuffer, bufferCapacity, "%s", json.UTF8String ?: "{\"open\":false}");
    return 1;
}

int chatdaw_au_gui_set_parameters_json(const char *parametersJson,
                                       char *errorMessage,
                                       size_t errorCapacity) {
    __block int result = 0;
    __block NSString *error = nil;
    NSDictionary *parameters = dictionaryFromJson(parametersJson);
    runOnMain(^{
        if (!gSession || !gSession.audioUnit) {
            error = @"AU 原生界面未打开";
            return;
        }
        applyParameters(gSession.audioUnit, parameters);
        result = 1;
    });
    if (!result) writeError(errorMessage, errorCapacity, error ?: @"AU 参数写入失败");
    return result;
}

int chatdaw_au_gui_has_custom_view(uint32_t componentType,
                                   uint32_t componentSubType,
                                   uint32_t componentManufacturer) {
    AudioComponent component = findComponent(componentType, componentSubType, componentManufacturer);
    if (!component) return 0;
    AudioUnit unit = NULL;
    if (AudioComponentInstanceNew(component, &unit) != noErr || !unit) return 0;
    UInt32 dataSize = 0;
    OSStatus status = AudioUnitGetPropertyInfo(unit, kAudioUnitProperty_CocoaUI, kAudioUnitScope_Global, 0, &dataSize, NULL);
    AudioComponentInstanceDispose(unit);
    return status == noErr && dataSize >= sizeof(void *) * 2;
}
