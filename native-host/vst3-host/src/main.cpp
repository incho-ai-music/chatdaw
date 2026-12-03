#include <dlfcn.h>

#include <cstdint>
#include <cstring>
#include <iostream>
#include <string>
#include <vector>

#include "render.h"
#include "gui.h"
#include "realtime.h"

namespace {

using TUID = unsigned char[16];
using TResult = int32_t;
using TCardinality = int32_t;

struct PClassInfo {
  TUID cid;
  int32_t cardinality;
  char category[32];
  char name[64];
};

struct FUnknown {
  virtual TResult queryInterface(const TUID iid, void** obj) = 0;
  virtual uint32_t addRef() = 0;
  virtual uint32_t release() = 0;
};

struct IPluginFactory : FUnknown {
  virtual TResult getFactoryInfo(void* info) = 0;
  virtual TCardinality countClasses() = 0;
  virtual TResult getClassInfo(int32_t index, PClassInfo* info) = 0;
  virtual TResult createInstance(const TUID cid, const TUID iid, void** obj) = 0;
};

using GetPluginFactoryProc = IPluginFactory* (*)();

std::string jsonEscape(const std::string& value) {
  std::string output;
  output.reserve(value.size() + 8);
  for (const unsigned char ch : value) {
    switch (ch) {
      case '"': output += "\\\""; break;
      case '\\': output += "\\\\"; break;
      case '\n': output += "\\n"; break;
      case '\r': output += "\\r"; break;
      case '\t': output += "\\t"; break;
      default:
        if (ch < 0x20) output += '?';
        else output += static_cast<char>(ch);
    }
  }
  return output;
}

std::string boundedString(const char* value, size_t size) {
  size_t length = 0;
  while (length < size && value[length] != '\0') length++;
  return std::string(value, length);
}

std::string hexId(const TUID id) {
  static const char* digits = "0123456789abcdef";
  std::string output;
  output.reserve(32);
  for (size_t index = 0; index < 16; index++) {
    const unsigned char byte = id[index];
    output += digits[(byte >> 4) & 0x0f];
    output += digits[byte & 0x0f];
  }
  return output;
}

void printFailure(const std::string& code, const std::string& detail) {
  std::cout << "{\"ok\":false,\"errorCode\":\"" << jsonEscape(code)
            << "\",\"error\":\"" << jsonEscape(detail) << "\"}" << std::endl;
}

int probe(const std::string& executablePath) {
  if (executablePath.empty()) {
    printFailure("VST3_EXECUTABLE_MISSING", "VST3 bundle 没有可加载的 Contents/MacOS 可执行文件");
    return 0;
  }

  dlerror();
  void* module = dlopen(executablePath.c_str(), RTLD_NOW | RTLD_LOCAL);
  if (!module) {
    const char* error = dlerror();
    printFailure("VST3_MODULE_LOAD_FAILED", error ? error : "dlopen failed");
    return 0;
  }

  dlerror();
  auto getPluginFactory = reinterpret_cast<GetPluginFactoryProc>(dlsym(module, "GetPluginFactory"));
  const char* symbolError = dlerror();
  if (!getPluginFactory || symbolError) {
    printFailure("VST3_FACTORY_SYMBOL_MISSING", symbolError ? symbolError : "GetPluginFactory not found");
    dlclose(module);
    return 0;
  }

  IPluginFactory* factory = nullptr;
  try {
    factory = getPluginFactory();
  } catch (...) {
    printFailure("VST3_FACTORY_CALL_FAILED", "GetPluginFactory threw an exception");
    dlclose(module);
    return 0;
  }
  if (!factory) {
    printFailure("VST3_FACTORY_EMPTY", "GetPluginFactory returned null");
    dlclose(module);
    return 0;
  }

  const TCardinality count = factory->countClasses();
  if (count < 0 || count > 4096) {
    printFailure("VST3_FACTORY_INVALID", "factory 返回了无效的 class 数量");
    factory->release();
    dlclose(module);
    return 0;
  }

  std::vector<PClassInfo> classes;
  for (TCardinality index = 0; index < count; index++) {
    PClassInfo info{};
    const TResult result = factory->getClassInfo(index, &info);
    if (result != 0) continue;
    classes.push_back(info);
  }

  std::cout << "{\"ok\":true,\"factoryReady\":true,\"classCount\":" << classes.size()
            << ",\"classes\":[";
  for (size_t index = 0; index < classes.size(); index++) {
    if (index) std::cout << ',';
    const PClassInfo& info = classes[index];
    std::cout << "{\"cid\":\"" << hexId(info.cid)
              << "\",\"category\":\"" << jsonEscape(boundedString(info.category, sizeof(info.category)))
              << "\",\"name\":\"" << jsonEscape(boundedString(info.name, sizeof(info.name))) << "\"}";
  }
  std::cout << "]}" << std::endl;

  factory->release();
  dlclose(module);
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc == 6 && std::string(argv[1]) == "--realtime") {
    try {
      return runVst3Realtime(argv[2], std::stod(argv[3]), std::stoi(argv[4]), std::stoi(argv[5]));
    } catch (...) {
      return 1;
    }
  }
  if (argc == 5 && std::string(argv[1]) == "--gui") {
    return runVst3Gui(argv[2], argv[3], argv[4]);
  }
  if (argc == 4 && std::string(argv[1]) == "--render") {
    return runVst3RenderRequest(argv[2], argv[3]);
  }
  if (argc == 3 && std::string(argv[1]) == "--inspect") {
    return runVst3Inspect(argv[2]);
  }
  if (argc != 2) {
    printFailure("VST3_PROBE_ARGUMENTS_INVALID", "用法：chatdaw-vst3-probe <Contents/MacOS/executable>");
    return 0;
  }
  return probe(argv[1]);
}
