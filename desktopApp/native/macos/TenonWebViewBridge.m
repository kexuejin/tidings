// SPDX-License-Identifier: GPL-3.0-only

#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <jni.h>
#import <math.h>

/**
 * Custom WKWebView subclass ensuring native macOS clipboard/editing shortcuts
 * (Cmd+C/V/X/A/Z) and mouse focus handoff work seamlessly inside an AWT/Compose NSWindow.
 */
@interface TenonWKWebView : WKWebView
@end

@implementation TenonWKWebView

- (void)mouseDown:(NSEvent *)event {
    if (self.window && self.window.firstResponder != self) {
        [self.window makeFirstResponder:self];
    }
    [super mouseDown:event];
}

- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if (event.type == NSEventTypeKeyDown) {
        NSEventModifierFlags flags = event.modifierFlags & NSEventModifierFlagDeviceIndependentFlagsMask;
        NSResponder *fr = self.window.firstResponder;
        BOOL isSelfOrChild = (fr == self) ||
            ([fr isKindOfClass:[NSView class]] && [(NSView *)fr isDescendantOf:self]);
        if (isSelfOrChild) {
            NSString *chars = event.charactersIgnoringModifiers.lowercaseString;
            if (flags == NSEventModifierFlagCommand) {
                if ([chars isEqualToString:@"c"]) {
                    return [NSApp sendAction:@selector(copy:) to:nil from:self];
                } else if ([chars isEqualToString:@"v"]) {
                    return [NSApp sendAction:@selector(paste:) to:nil from:self];
                } else if ([chars isEqualToString:@"x"]) {
                    return [NSApp sendAction:@selector(cut:) to:nil from:self];
                } else if ([chars isEqualToString:@"a"]) {
                    return [NSApp sendAction:@selector(selectAll:) to:nil from:self];
                } else if ([chars isEqualToString:@"z"]) {
                    return [NSApp sendAction:@selector(undo:) to:nil from:self];
                }
            } else if (flags == (NSEventModifierFlagCommand | NSEventModifierFlagShift)) {
                if ([chars isEqualToString:@"z"]) {
                    return [NSApp sendAction:@selector(redo:) to:nil from:self];
                }
            }
        }
    }
    return [super performKeyEquivalent:event];
}

@end

@interface TenonWebViewHost : NSObject <WKUIDelegate, WKNavigationDelegate>
@property (nonatomic, strong) TenonWKWebView *webView;
@property (nonatomic, weak) NSView *hostContentView;
@property (nonatomic, assign) double lastX;
@property (nonatomic, assign) double lastY;
@property (nonatomic, assign) double lastW;
@property (nonatomic, assign) double lastH;
@property (nonatomic, assign) BOOL desiredVisible;
- (void)applyBounds;
- (void)detach;
@end

@implementation TenonWebViewHost

- (void)applyBounds {
    NSView *cv = self.hostContentView;
    if (!cv || !self.webView) return;
    CGFloat w = MAX(1.0, self.lastW);
    CGFloat h = MAX(1.0, self.lastH);
    CGFloat yView = cv.isFlipped ? self.lastY : (cv.bounds.size.height - self.lastY - h);
    self.webView.frame = NSMakeRect(self.lastX, yView, w, h);
    self.webView.hidden = !self.desiredVisible || self.lastW < 2.0 || self.lastH < 2.0;
}

- (void)onHostFrameChanged:(NSNotification *)note {
    [self applyBounds];
}

- (void)detach {
    [[NSNotificationCenter defaultCenter] removeObserver:self];
    if (self.webView) {
        self.webView.UIDelegate = nil;
        self.webView.navigationDelegate = nil;
        [self.webView stopLoading];
        [self.webView removeFromSuperview];
        self.webView = nil;
    }
    self.hostContentView = nil;
}

#pragma mark - WKNavigationDelegate

+ (BOOL)isAllowedLoopbackURL:(NSURL *)url {
    if (!url) return NO;
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"about"] || [scheme isEqualToString:@"data"] || [scheme isEqualToString:@"blob"]) {
        return YES;
    }
    if (![scheme isEqualToString:@"http"] && ![scheme isEqualToString:@"https"]) {
        return NO;
    }
    NSString *host = url.host.lowercaseString;
    return [host isEqualToString:@"127.0.0.1"] ||
           [host isEqualToString:@"localhost"] ||
           [host isEqualToString:@"::1"] ||
           [host isEqualToString:@"[::1]"];
}

- (void)webView:(WKWebView *)webView
decidePolicyForNavigationAction:(WKNavigationAction *)navigationAction
decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = navigationAction.request.URL;
    if ([TenonWebViewHost isAllowedLoopbackURL:url]) {
        decisionHandler(WKNavigationActionPolicyAllow);
    } else {
        if (url && ([url.scheme.lowercaseString isEqualToString:@"http"] ||
                    [url.scheme.lowercaseString isEqualToString:@"https"])) {
            [[NSWorkspace sharedWorkspace] openURL:url];
        }
        decisionHandler(WKNavigationActionPolicyCancel);
    }
}

#pragma mark - WKUIDelegate

- (WKWebView *)webView:(WKWebView *)webView
createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
   forNavigationAction:(WKNavigationAction *)navigationAction
        windowFeatures:(WKWindowFeatures *)windowFeatures {
    NSURL *url = navigationAction.request.URL;
    if (url) {
        [[NSWorkspace sharedWorkspace] openURL:url];
    }
    return nil;
}

- (void)webView:(WKWebView *)webView
runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(NSArray<NSURL *> * _Nullable URLs))completionHandler {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = NO;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    NSWindow *win = webView.window;
    if (win) {
        [panel beginSheetModalForWindow:win completionHandler:^(NSModalResponse result) {
            if (result == NSModalResponseOK) {
                completionHandler(panel.URLs);
            } else {
                completionHandler(nil);
            }
        }];
    } else {
        NSModalResponse result = [panel runModal];
        completionHandler(result == NSModalResponseOK ? panel.URLs : nil);
    }
}

- (void)webView:(WKWebView *)webView
runJavaScriptAlertPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(void))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = message ?: @"";
    [alert addButtonWithTitle:@"OK"];
    NSWindow *win = webView.window;
    if (win) {
        [alert beginSheetModalForWindow:win completionHandler:^(NSModalResponse r) {
            completionHandler();
        }];
    } else {
        [alert runModal];
        completionHandler();
    }
}

- (void)webView:(WKWebView *)webView
runJavaScriptConfirmPanelWithMessage:(NSString *)message
initiatedByFrame:(WKFrameInfo *)frame
completionHandler:(void (^)(BOOL result))completionHandler {
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = message ?: @"";
    [alert addButtonWithTitle:@"OK"];
    [alert addButtonWithTitle:@"Cancel"];
    NSWindow *win = webView.window;
    if (win) {
        [alert beginSheetModalForWindow:win completionHandler:^(NSModalResponse r) {
            completionHandler(r == NSAlertFirstButtonReturn);
        }];
    } else {
        NSModalResponse r = [alert runModal];
        completionHandler(r == NSAlertFirstButtonReturn);
    }
}

@end

static NSMutableDictionary<NSNumber *, TenonWebViewHost *> *gHosts = nil;

static NSMutableDictionary<NSNumber *, TenonWebViewHost *> *hostsMap(void) {
    if (!gHosts) {
        gHosts = [[NSMutableDictionary alloc] init];
    }
    return gHosts;
}

static NSString *copyJString(JNIEnv *env, jstring str) {
    if (!str) return @"";
    const char *utf = (*env)->GetStringUTFChars(env, str, NULL);
    if (!utf) return @"";
    NSString *result = [NSString stringWithUTF8String:utf];
    (*env)->ReleaseStringUTFChars(env, str, utf);
    return result ?: @"";
}

static NSWindow *findMatchingNSWindow(NSString *title, double awtX, double awtY, double awtW, double awtH) {
    NSArray<NSScreen *> *screens = [NSScreen screens];
    CGFloat primaryH = screens.count > 0 ? screens.firstObject.frame.size.height : 0.0;
    CGFloat expectedCocoaY = primaryH - (awtY + awtH);

    NSWindow *best = nil;
    int bestScore = -1;
    for (NSWindow *win in [NSApp windows]) {
        if (!win.isVisible || !win.contentView) continue;
        NSRect f = win.frame;
        if (f.size.width < 120.0 || f.size.height < 120.0) continue;
        int score = 0;
        if (title.length > 0 && [win.title isEqualToString:title]) {
            score += 100;
        }
        if (awtW > 0.0 && awtH > 0.0 &&
            fabs(f.origin.x - awtX) <= 10.0 &&
            fabs(f.origin.y - expectedCocoaY) <= 10.0 &&
            fabs(f.size.width - awtW) <= 10.0 &&
            fabs(f.size.height - awtH) <= 10.0) {
            score += 200;
        }
        if (win.isKeyWindow || win.isMainWindow) {
            score += 20;
        }
        if (score > bestScore) {
            bestScore = score;
            best = win;
        }
    }
    return best;
}

static void applyAppearanceToWebView(WKWebView *wv, BOOL isDark) {
    if (!wv) return;
    NSAppearanceName name = isDark ? NSAppearanceNameDarkAqua : NSAppearanceNameAqua;
    wv.appearance = [NSAppearance appearanceNamed:name];
}

JNIEXPORT jboolean JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeCreate(
    JNIEnv *env,
    jobject thiz,
    jlong handleId,
    jstring jTitle,
    jdouble winX,
    jdouble winY,
    jdouble winW,
    jdouble winH,
    jdouble x,
    jdouble y,
    jdouble w,
    jdouble h,
    jstring jUrl,
    jboolean isDark
) {
    NSString *title = copyJString(env, jTitle);
    NSString *urlStr = copyJString(env, jUrl);
    BOOL dark = (isDark == JNI_TRUE);
    NSNumber *key = @(handleId);

    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *existing = hostsMap()[key];
        if (existing) {
            [existing detach];
            [hostsMap() removeObjectForKey:key];
        }

        NSWindow *win = findMatchingNSWindow(title, winX, winY, winW, winH);
        if (!win || !win.contentView) return;
        NSView *cv = win.contentView;
        cv.postsFrameChangedNotifications = YES;

        WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
        cfg.preferences.javaScriptCanOpenWindowsAutomatically = YES;
        @try {
            [cfg.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
        } @catch (NSException *ignored) {}

        TenonWKWebView *wv = [[TenonWKWebView alloc] initWithFrame:NSZeroRect configuration:cfg];
        wv.autoresizingMask = NSViewNotSizable;
        @try {
            [wv setValue:@NO forKey:@"drawsBackground"];
        } @catch (NSException *ignored) {}
        applyAppearanceToWebView(wv, dark);

        TenonWebViewHost *host = [[TenonWebViewHost alloc] init];
        host.webView = wv;
        host.hostContentView = cv;
        host.lastX = x;
        host.lastY = y;
        host.lastW = w;
        host.lastH = h;
        host.desiredVisible = YES;
        wv.UIDelegate = host;
        wv.navigationDelegate = host;

        [cv addSubview:wv positioned:NSWindowAbove relativeTo:nil];
        [host applyBounds];

        [[NSNotificationCenter defaultCenter] addObserver:host
                                                 selector:@selector(onHostFrameChanged:)
                                                     name:NSViewFrameDidChangeNotification
                                                   object:cv];
        hostsMap()[key] = host;

        NSURL *nsUrl = [NSURL URLWithString:urlStr];
        if (nsUrl && [TenonWebViewHost isAllowedLoopbackURL:nsUrl]) {
            [wv loadRequest:[NSURLRequest requestWithURL:nsUrl]];
        }
    });
    return JNI_TRUE;
}

JNIEXPORT void JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeSetBounds(
    JNIEnv *env,
    jobject thiz,
    jlong handleId,
    jdouble x,
    jdouble y,
    jdouble w,
    jdouble h
) {
    NSNumber *key = @(handleId);
    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *host = hostsMap()[key];
        if (!host) return;
        host.lastX = x;
        host.lastY = y;
        host.lastW = w;
        host.lastH = h;
        [host applyBounds];
    });
}

JNIEXPORT void JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeSetVisible(
    JNIEnv *env,
    jobject thiz,
    jlong handleId,
    jboolean visible
) {
    NSNumber *key = @(handleId);
    BOOL vis = (visible == JNI_TRUE);
    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *host = hostsMap()[key];
        if (!host) return;
        host.desiredVisible = vis;
        [host applyBounds];
    });
}

JNIEXPORT void JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeLoadUrl(
    JNIEnv *env,
    jobject thiz,
    jlong handleId,
    jstring jUrl
) {
    NSNumber *key = @(handleId);
    NSString *urlStr = copyJString(env, jUrl);
    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *host = hostsMap()[key];
        if (!host || !host.webView) return;
        NSURL *nsUrl = [NSURL URLWithString:urlStr];
        if (nsUrl && [TenonWebViewHost isAllowedLoopbackURL:nsUrl]) {
            [host.webView loadRequest:[NSURLRequest requestWithURL:nsUrl]];
        }
    });
}

JNIEXPORT void JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeEvalJs(
    JNIEnv *env,
    jobject thiz,
    jlong handleId,
    jstring jScript
) {
    NSNumber *key = @(handleId);
    NSString *script = copyJString(env, jScript);
    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *host = hostsMap()[key];
        if (!host || !host.webView) return;
        [host.webView evaluateJavaScript:script completionHandler:nil];
    });
}

JNIEXPORT void JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeSetDark(
    JNIEnv *env,
    jobject thiz,
    jlong handleId,
    jboolean isDark
) {
    NSNumber *key = @(handleId);
    BOOL dark = (isDark == JNI_TRUE);
    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *host = hostsMap()[key];
        if (!host || !host.webView) return;
        applyAppearanceToWebView(host.webView, dark);
    });
}

JNIEXPORT void JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeReload(
    JNIEnv *env,
    jobject thiz,
    jlong handleId
) {
    NSNumber *key = @(handleId);
    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *host = hostsMap()[key];
        if (!host || !host.webView) return;
        [host.webView reload];
    });
}

JNIEXPORT void JNICALL
Java_com_kapp_tenon_desktop_MacosWebViewBridge_nativeDestroy(
    JNIEnv *env,
    jobject thiz,
    jlong handleId
) {
    NSNumber *key = @(handleId);
    dispatch_async(dispatch_get_main_queue(), ^{
        TenonWebViewHost *host = hostsMap()[key];
        if (!host) return;
        [host detach];
        [hostsMap() removeObjectForKey:key];
    });
}
