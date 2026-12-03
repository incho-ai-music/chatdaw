#import <AppKit/AppKit.h>

#include <algorithm>
#include <atomic>
#include <cstdlib>
#include <iostream>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>

#include "gui.h"
#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

std::mutex gOutputMutex;
std::atomic<bool> gGuiClosing {false};

void emitLine(const std::string& line) {
  std::lock_guard<std::mutex> lock(gOutputMutex);
  std::cout << line << std::endl;
}

class GuiHost final : public IComponentHandler, public IPlugFrame {
 public:
  GuiHost(IEditController* controller, IPlugView* view) : controller_(controller), view_(view) {}
  void setWindow(NSWindow* window) { window_ = window; }

  tresult PLUGIN_API queryInterface(const TUID iid, void** obj) override {
    if (!obj) return kInvalidArgument;
    QUERY_INTERFACE(iid, obj, FUnknown::iid, IComponentHandler)
    QUERY_INTERFACE(iid, obj, IComponentHandler::iid, IComponentHandler)
    QUERY_INTERFACE(iid, obj, IPlugFrame::iid, IPlugFrame)
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1; }
  uint32 PLUGIN_API release() override { return 1; }

  tresult PLUGIN_API beginEdit(ParamID) override { return kResultTrue; }
  tresult PLUGIN_API performEdit(ParamID id, ParamValue valueNormalized) override {
    if (controller_) controller_->setParamNormalized(id, valueNormalized);
    std::ostringstream out;
    out << "PARAM\t" << id << "\t" << valueNormalized;
    emitLine(out.str());
    return kResultTrue;
  }
  tresult PLUGIN_API endEdit(ParamID) override { return kResultTrue; }
  tresult PLUGIN_API restartComponent(int32) override { return kResultTrue; }

  tresult PLUGIN_API resizeView(IPlugView* view, ViewRect* newSize) override {
    if (!view || !newSize || view != view_) return kInvalidArgument;
    const CGFloat width = std::max<int32>(320, newSize->getWidth());
    const CGFloat height = std::max<int32>(180, newSize->getHeight());
    if (window_) {
      NSRect content = [window_ contentRectForFrameRect:window_.frame];
      content.size = NSMakeSize(width, height);
      NSRect frame = [window_ frameRectForContentRect:content];
      [window_ setFrame:frame display:YES animate:NO];
    }
    return view->onSize(newSize);
  }

 private:
  IEditController* controller_ {nullptr};
  IPlugView* view_ {nullptr};
  __strong NSWindow* window_ {nil};
};

}  // namespace

// Objective-C declarations must live at global scope (not inside a C++ namespace).
@interface ChatDawVST3WindowDelegate : NSObject <NSWindowDelegate>
@end

@implementation ChatDawVST3WindowDelegate
- (void)windowWillClose:(NSNotification*)notification {
  (void)notification;
  gGuiClosing.store(true);
  emitLine("CLOSED");
  [NSApp stop:nil];
}
@end

namespace {

void startStdinThread(IEditController* controller) {
  std::thread([controller]() {
    std::string line;
    while (std::getline(std::cin, line)) {
      if (line == "CLOSE") {
        if (gGuiClosing.exchange(true)) break;
        dispatch_async(dispatch_get_main_queue(), ^{
          NSWindow* window = NSApp.keyWindow ?: NSApp.mainWindow;
          if (window) [window performClose:nil];
          else [NSApp stop:nil];
        });
        break;
      }
      if (line.rfind("SET\t", 0) == 0) {
        const auto first = line.find('\t', 4);
        if (first == std::string::npos) continue;
        try {
          const ParamID id = static_cast<ParamID>(std::stoul(line.substr(4, first - 4)));
          const ParamValue value = std::stod(line.substr(first + 1));
          dispatch_async(dispatch_get_main_queue(), ^{
            if (!gGuiClosing.load() && controller) controller->setParamNormalized(id, value);
          });
        } catch (...) {}
      }
    }
  }).detach();
}

}  // namespace

int runVst3Gui(const char* bundlePathRaw, const char* effectIdRaw, const char* nameRaw) {
  // Keep the bundle outside Cocoa's autorelease-pool scope for ordinary error
  // returns. The successful close path uses the isolated-worker exit below.
  VST3::Hosting::Module::Ptr module;
  @autoreleasepool {
    const std::string bundlePath = bundlePathRaw ? bundlePathRaw : "";
    const std::string effectId = effectIdRaw ? effectIdRaw : "";
    const std::string name = nameRaw ? nameRaw : "VST3 Plugin";
    try {
      std::string moduleError;
      module = VST3::Hosting::Module::create(bundlePath, moduleError);
      if (!module) {
        emitLine("ERROR\tVST3_MODULE_LOAD_FAILED\t" + moduleError);
        return 2;
      }

      VST3::Hosting::ClassInfo selected;
      bool found = false;
      for (const auto& info : module->getFactory().classInfos()) {
        if (info.category() == kVstAudioEffectClass) {
          selected = info;
          found = true;
          break;
        }
      }
      if (!found) {
        emitLine("ERROR\tVST3_AUDIO_CLASS_MISSING\tNo audio effect class");
        return 3;
      }

      HostApplication hostApplication;
      PluginContextFactory::instance().setPluginContext(&hostApplication);
      PlugProvider provider(module->getFactory(), selected, true);
      if (!provider.initialize()) {
        emitLine("ERROR\tVST3_PLUGIN_INITIALIZE_FAILED\tComponent/controller init failed");
        return 4;
      }
      auto controller = provider.getControllerPtr();
      if (!controller) {
        emitLine("ERROR\tVST3_CONTROLLER_MISSING\tPlugin has no edit controller");
        return 5;
      }

      IPlugView* rawView = controller->createView(ViewType::kEditor);
      if (!rawView) {
        emitLine("ERROR\tVST3_GUI_UNAVAILABLE\tPlugin did not create an editor view");
        return 6;
      }
      IPtr<IPlugView> view = owned(rawView);
      if (view->isPlatformTypeSupported(kPlatformTypeNSView) != kResultTrue) {
        emitLine("ERROR\tVST3_GUI_PLATFORM_UNSUPPORTED\tPlugin does not support NSView");
        return 7;
      }

      [NSApplication sharedApplication];
      [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];

      ViewRect rect{};
      if (view->getSize(&rect) != kResultTrue || rect.getWidth() <= 0 || rect.getHeight() <= 0) {
        rect = ViewRect(0, 0, 900, 650);
      }
      const CGFloat width = std::max<int32>(320, rect.getWidth());
      const CGFloat height = std::max<int32>(180, rect.getHeight());
      NSView* container = [[NSView alloc] initWithFrame:NSMakeRect(0, 0, width, height)];
      NSWindow* window = [[NSWindow alloc]
          initWithContentRect:NSMakeRect(0, 0, width, height)
                    styleMask:(NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable)
                      backing:NSBackingStoreBuffered
                        defer:NO];
      window.title = [NSString stringWithUTF8String:name.c_str()];
      window.contentView = container;
      window.minSize = NSMakeSize(320, 180);

      GuiHost host(controller, view);
      host.setWindow(window);
      controller->setComponentHandler(&host);
      view->setFrame(&host);
      if (view->attached((__bridge void*)container, kPlatformTypeNSView) != kResultTrue) {
        controller->setComponentHandler(nullptr);
        emitLine("ERROR\tVST3_GUI_ATTACH_FAILED\tIPlugView::attached failed");
        return 8;
      }
      view->onSize(&rect);

      __attribute__((objc_precise_lifetime)) ChatDawVST3WindowDelegate* delegate = [[ChatDawVST3WindowDelegate alloc] init];
      window.delegate = delegate;
      [window center];
      [window makeKeyAndOrderFront:nil];
      [NSApp activateIgnoringOtherApps:YES];

      gGuiClosing.store(false);
      std::ostringstream ready;
      ready << "READY\t" << effectId << "\t" << static_cast<int>(width) << "\t" << static_cast<int>(height);
      emitLine(ready.str());
      startStdinThread(controller);
      [NSApp run];

      view->setFrame(nullptr);
      view->removed();
      controller->setComponentHandler(nullptr);
      window.delegate = nil;
      window.contentView = nil;
      host.setWindow(nil);

      // This executable is a disposable, one-editor worker. Some third-party
      // editors leave invalid Objective-C objects in Cocoa's outer autorelease
      // pool after their VST3 view has been removed. Draining that pool during
      // normal C++ return then raises EXC_BAD_ACCESS even though the editor was
      // already closed correctly. Drop our view references and finish the
      // isolated worker without a second Cocoa teardown pass; the OS reclaims
      // the remaining provider/module state with the worker process.
      view = nullptr;
      controller = nullptr;
      std::cout.flush();
      std::cerr.flush();
      std::_Exit(0);
    } catch (const std::exception& error) {
      emitLine(std::string("ERROR\tVST3_GUI_EXCEPTION\t") + error.what());
      return 9;
    } catch (...) {
      emitLine("ERROR\tVST3_GUI_EXCEPTION\tUnknown exception");
      return 10;
    }
  }
}
