#include "render.h"

#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "public.sdk/source/vst/utility/stringconvert.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <limits>
#include <regex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <utility>
#include <vector>

namespace {

using namespace Steinberg;
using namespace Steinberg::Vst;

struct RenderParam {
  ParamID id = kNoParamId;
  double value = 0.0;
  int64_t time = 0;
};

struct AudioFile {
  uint16_t format = 0;
  uint16_t bits = 0;
  uint16_t channels = 0;
  uint32_t sampleRate = 0;
  std::vector<std::vector<Sample32>> data;

  size_t frames() const { return data.empty() ? 0 : data[0].size(); }
};

std::string readText(const std::string& path) {
  std::ifstream input(path, std::ios::binary);
  if (!input) throw std::runtime_error("无法读取请求文件");
  std::ostringstream output;
  output << input.rdbuf();
  return output.str();
}

void writeText(const std::string& path, const std::string& text) {
  std::ofstream output(path, std::ios::binary | std::ios::trunc);
  if (!output) throw std::runtime_error("无法写入响应文件");
  output << text;
}

std::string jsonEscape(const std::string& value) {
  std::string output;
  for (const unsigned char ch : value) {
    switch (ch) {
      case '"': output += "\\\""; break;
      case '\\': output += "\\\\"; break;
      case '\n': output += "\\n"; break;
      case '\r': output += "\\r"; break;
      case '\t': output += "\\t"; break;
      default: output += ch < 0x20 ? '?' : static_cast<char>(ch);
    }
  }
  return output;
}

std::string jsonString(const std::string& json, const std::string& key, const std::string& fallback = "") {
  const std::regex pattern("\\\"" + key + "\\\"\\s*:\\s*\\\"([^\\\"]*)\\\"");
  std::smatch match;
  if (!std::regex_search(json, match, pattern)) return fallback;
  return match[1].str();
}

std::string jsonObject(const std::string& json, const std::string& key) {
  const std::string marker = "\"" + key + "\"";
  const size_t keyPos = json.find(marker);
  if (keyPos == std::string::npos) return {};
  const size_t open = json.find('{', keyPos + marker.size());
  if (open == std::string::npos) return {};
  int depth = 0;
  bool quoted = false;
  bool escaped = false;
  for (size_t index = open; index < json.size(); index++) {
    const char ch = json[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch == '\\') escaped = true;
      else if (ch == '"') quoted = false;
      continue;
    }
    if (ch == '"') quoted = true;
    else if (ch == '{') depth++;
    else if (ch == '}' && --depth == 0) return json.substr(open, index - open + 1);
  }
  return {};
}

std::string jsonArray(const std::string& json, const std::string& key) {
  const std::string marker = "\"" + key + "\"";
  const size_t keyPos = json.find(marker);
  if (keyPos == std::string::npos) return {};
  const size_t open = json.find('[', keyPos + marker.size());
  if (open == std::string::npos) return {};
  int depth = 0;
  bool quoted = false;
  bool escaped = false;
  for (size_t index = open; index < json.size(); index++) {
    const char ch = json[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch == '\\') escaped = true;
      else if (ch == '"') quoted = false;
      continue;
    }
    if (ch == '"') quoted = true;
    else if (ch == '[') depth++;
    else if (ch == ']' && --depth == 0) return json.substr(open, index - open + 1);
  }
  return {};
}

double jsonNumber(const std::string& json, const std::string& key, double fallback = 0.0) {
  const std::regex pattern("\\\"" + key + "\\\"\\s*:\\s*(-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?)");
  std::smatch match;
  if (!std::regex_search(json, match, pattern)) return fallback;
  try {
    return std::stod(match[1].str());
  } catch (...) {
    return fallback;
  }
}

std::string firstChainObject(const std::string& request) {
  const std::string chain = jsonArray(request, "chain");
  const size_t open = chain.find('{');
  if (open == std::string::npos) return {};
  int depth = 0;
  bool quoted = false;
  bool escaped = false;
  for (size_t index = open; index < chain.size(); index++) {
    const char ch = chain[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (ch == '\\') escaped = true;
      else if (ch == '"') quoted = false;
      continue;
    }
    if (ch == '"') quoted = true;
    else if (ch == '{') depth++;
    else if (ch == '}' && --depth == 0) return chain.substr(open, index - open + 1);
  }
  return {};
}

uint32_t parseParamId(const std::string& raw) {
  try {
    const unsigned long long value = std::stoull(raw);
    if (value > std::numeric_limits<uint32_t>::max()) return kNoParamId;
    return static_cast<uint32_t>(value);
  } catch (...) {
    return kNoParamId;
  }
}

std::vector<RenderParam> parseStaticParams(const std::string& pluginJson) {
  const std::string object = jsonObject(pluginJson, "params");
  if (object.empty()) return {};
  const std::regex pattern("\\\"([^\\\"]+)\\\"\\s*:\\s*(-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?)");
  std::vector<RenderParam> result;
  for (std::sregex_iterator it(object.begin(), object.end(), pattern), end; it != end; ++it) {
    const uint32_t id = parseParamId((*it)[1].str());
    if (id == kNoParamId) continue;
    result.push_back({id, std::clamp(std::stod((*it)[2].str()), 0.0, 1.0), 0});
  }
  return result;
}

std::vector<RenderParam> parseParamEvents(const std::string& pluginJson) {
  const std::string array = jsonArray(pluginJson, "paramEvents");
  if (array.empty()) return {};
  const std::regex pattern(
      "\\{[^{}]*\\\"id\\\"\\s*:\\s*(?:\\\"([^\\\"]+)\\\"|([0-9]+))[^{}]*"
      "\\\"time\\\"\\s*:\\s*(-?[0-9]+)[^{}]*"
      "\\\"value\\\"\\s*:\\s*(-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?)");
  std::vector<RenderParam> result;
  for (std::sregex_iterator it(array.begin(), array.end(), pattern), end; it != end; ++it) {
    const std::string idText = (*it)[1].matched ? (*it)[1].str() : (*it)[2].str();
    const uint32_t id = parseParamId(idText);
    if (id == kNoParamId) continue;
    result.push_back({id, std::clamp(std::stod((*it)[4].str()), 0.0, 1.0), std::max<int64_t>(0, std::stoll((*it)[3].str()))});
  }
  std::sort(result.begin(), result.end(), [](const RenderParam& left, const RenderParam& right) {
    return left.time < right.time;
  });
  return result;
}

uint16_t readU16(const std::vector<uint8_t>& bytes, size_t offset) {
  if (offset + 2 > bytes.size()) throw std::runtime_error("WAV 数据损坏");
  return static_cast<uint16_t>(bytes[offset] | (bytes[offset + 1] << 8));
}

uint32_t readU32(const std::vector<uint8_t>& bytes, size_t offset) {
  if (offset + 4 > bytes.size()) throw std::runtime_error("WAV 数据损坏");
  return static_cast<uint32_t>(bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24));
}

AudioFile readWav(const std::string& path) {
  std::ifstream input(path, std::ios::binary);
  if (!input) throw std::runtime_error("VST3 输入 WAV 不存在");
  const std::vector<uint8_t> bytes((std::istreambuf_iterator<char>(input)), std::istreambuf_iterator<char>());
  if (bytes.size() < 44 || std::memcmp(bytes.data(), "RIFF", 4) != 0 || std::memcmp(bytes.data() + 8, "WAVE", 4) != 0) {
    throw std::runtime_error("VST3 只支持 RIFF/WAVE 输入");
  }
  AudioFile file;
  size_t dataOffset = 0;
  size_t dataSize = 0;
  for (size_t offset = 12; offset + 8 <= bytes.size();) {
    const uint32_t chunkSize = readU32(bytes, offset + 4);
    const size_t chunkData = offset + 8;
    if (chunkData + chunkSize > bytes.size()) throw std::runtime_error("WAV chunk 越界");
    if (std::memcmp(bytes.data() + offset, "fmt ", 4) == 0 && chunkSize >= 16) {
      file.format = readU16(bytes, chunkData);
      file.channels = readU16(bytes, chunkData + 2);
      file.sampleRate = readU32(bytes, chunkData + 4);
      file.bits = readU16(bytes, chunkData + 14);
    } else if (std::memcmp(bytes.data() + offset, "data", 4) == 0) {
      dataOffset = chunkData;
      dataSize = chunkSize;
    }
    offset = chunkData + chunkSize + (chunkSize & 1);
  }
  if (!file.channels || !file.sampleRate || !dataOffset || !dataSize) throw std::runtime_error("WAV 缺少 fmt 或 data");
  const size_t bytesPerSample = file.bits / 8;
  const size_t frameBytes = bytesPerSample * file.channels;
  if (!bytesPerSample || !frameBytes || dataSize < frameBytes) throw std::runtime_error("WAV 音频格式不支持");
  const size_t frames = dataSize / frameBytes;
  file.data.assign(file.channels, std::vector<Sample32>(frames));
  for (size_t frame = 0; frame < frames; frame++) {
    for (size_t channel = 0; channel < file.channels; channel++) {
      const size_t pos = dataOffset + frame * frameBytes + channel * bytesPerSample;
      if (file.format == 3 && file.bits == 32) {
        float value = 0;
        std::memcpy(&value, bytes.data() + pos, sizeof(float));
        file.data[channel][frame] = std::isfinite(value) ? value : 0.0f;
      } else if (file.format == 1 && file.bits == 16) {
        file.data[channel][frame] = static_cast<Sample32>(static_cast<int16_t>(readU16(bytes, pos))) / 32768.0f;
      } else if (file.format == 1 && file.bits == 24) {
        int32_t value = bytes[pos] | (bytes[pos + 1] << 8) | (bytes[pos + 2] << 16);
        if (value & 0x800000) value |= ~0xFFFFFF;
        file.data[channel][frame] = static_cast<Sample32>(value) / 8388608.0f;
      } else if (file.format == 1 && file.bits == 32) {
        file.data[channel][frame] = static_cast<Sample32>(static_cast<int32_t>(readU32(bytes, pos))) / 2147483648.0f;
      } else {
        throw std::runtime_error("VST3 仅支持 PCM 16/24/32 或 Float32 WAV");
      }
    }
  }
  return file;
}

void writeWavFloat32(const std::string& path, const AudioFile& file) {
  const uint32_t frames = static_cast<uint32_t>(file.frames());
  const uint16_t channels = file.channels;
  const uint32_t dataSize = frames * channels * sizeof(float);
  std::ofstream output(path, std::ios::binary | std::ios::trunc);
  if (!output) throw std::runtime_error("无法写入 VST3 输出 WAV");
  auto putU16 = [&output](uint16_t value) { output.put(static_cast<char>(value & 0xff)); output.put(static_cast<char>((value >> 8) & 0xff)); };
  auto putU32 = [&output](uint32_t value) { for (int index = 0; index < 4; index++) output.put(static_cast<char>((value >> (index * 8)) & 0xff)); };
  output.write("RIFF", 4); putU32(36 + dataSize); output.write("WAVE", 4);
  output.write("fmt ", 4); putU32(16); putU16(3); putU16(channels); putU32(file.sampleRate);
  putU32(file.sampleRate * channels * sizeof(float)); putU16(channels * sizeof(float)); putU16(32);
  output.write("data", 4); putU32(dataSize);
  for (uint32_t frame = 0; frame < frames; frame++) {
    for (uint16_t channel = 0; channel < channels; channel++) {
      const float value = std::clamp(file.data[channel][frame], -1.0f, 1.0f);
      output.write(reinterpret_cast<const char*>(&value), sizeof(float));
    }
  }
}

std::string failureJson(const std::string& code, const std::string& detail) {
  return "{\"ok\":false,\"errorCode\":\"" + jsonEscape(code) + "\",\"error\":\"" + jsonEscape(detail) + "\"}";
}

std::string successJson(const std::string& outputPath, size_t frames, size_t appliedEvents, size_t parameterCount, size_t channels,
                        uint32_t latencySamples, bool sidechainInjected) {
  std::ostringstream output;
  output << "{\"ok\":true,\"output\":{\"kind\":\"file\",\"path\":\"" << jsonEscape(outputPath)
         << "\"},\"frames\":" << frames << ",\"channels\":" << channels
         << ",\"appliedParamEvents\":" << appliedEvents << ",\"parameterCount\":" << parameterCount
         << ",\"latencySamples\":" << latencySamples << ",\"latencyKnown\":true"
         << ",\"sidechainInjected\":" << (sidechainInjected ? "true" : "false") << "}";
  return output.str();
}

template <typename Sample>
bool processAudioBlocks(IAudioProcessor& processor, IComponent& component, const AudioFile& input, AudioFile& output,
                        const AudioFile* auxiliaryInput, int32 auxiliaryBusIndex, int32 inputChannels, int32 outputChannels, ProcessModes processMode,
                        const std::vector<RenderParam>& staticParams, const std::vector<RenderParam>& timedParams,
                        size_t& appliedEvents, std::string& error) {
  constexpr int32 blockSize = 512;
  constexpr int32 symbolicSampleSize = std::is_same_v<Sample, Sample32> ? kSample32 : kSample64;
  HostProcessData processData;
  if (!processData.prepare(component, 0, symbolicSampleSize)) {
    error = "无法创建 VST3 process buffers";
    return false;
  }

  ParameterChanges parameterChanges(32);
  ProcessContext processContext{};
  processContext.sampleRate = input.sampleRate;
  processContext.tempo = 120.0;
  processContext.state = ProcessContext::kTempoValid | ProcessContext::kProjectTimeMusicValid;
  for (size_t offset = 0; offset < input.frames(); offset += blockSize) {
    const int32 frames = static_cast<int32>(std::min<size_t>(blockSize, input.frames() - offset));
    std::vector<std::vector<Sample>> inputBuffers(inputChannels, std::vector<Sample>(frames, 0));
    std::vector<std::vector<Sample>> outputBuffers(outputChannels, std::vector<Sample>(frames, 0));
    const int32 auxiliaryChannels = auxiliaryInput ? std::min<int32>(2, static_cast<int32>(auxiliaryInput->channels)) : 0;
    std::vector<std::vector<Sample>> auxiliaryBuffers(auxiliaryChannels, std::vector<Sample>(frames, 0));
    for (int32 channel = 0; channel < inputChannels; channel++) {
      const int sourceChannel = std::min<int32>(channel, input.channels - 1);
      for (int32 frame = 0; frame < frames; frame++) {
        inputBuffers[channel][frame] = static_cast<Sample>(input.data[sourceChannel][offset + frame]);
      }
    }
    std::vector<Sample*> inputPointers(inputChannels);
    std::vector<Sample*> outputPointers(outputChannels);
    for (int32 channel = 0; channel < inputChannels; channel++) inputPointers[channel] = inputBuffers[channel].data();
    for (int32 channel = 0; channel < outputChannels; channel++) outputPointers[channel] = outputBuffers[channel].data();
    std::vector<Sample*> auxiliaryPointers(auxiliaryChannels);
    for (int32 channel = 0; channel < auxiliaryChannels; channel++) {
      auxiliaryPointers[channel] = auxiliaryBuffers[channel].data();
      const int sourceChannel = std::min<int32>(channel, auxiliaryInput->channels - 1);
      for (int32 frame = 0; frame < frames; frame++) {
        const size_t sourceFrame = std::min<size_t>(auxiliaryInput->frames() - 1, offset + frame);
        auxiliaryBuffers[channel][frame] = static_cast<Sample>(auxiliaryInput->data[sourceChannel][sourceFrame]);
      }
    }
    const bool buffersReady = [&]() {
      if constexpr (std::is_same_v<Sample, Sample32>) {
        return processData.setChannelBuffers(kInput, 0, inputPointers.data(), inputChannels) &&
               processData.setChannelBuffers(kOutput, 0, outputPointers.data(), outputChannels);
      } else {
        return processData.setChannelBuffers64(kInput, 0, inputPointers.data(), inputChannels) &&
               processData.setChannelBuffers64(kOutput, 0, outputPointers.data(), outputChannels);
      }
    }();
    bool auxiliaryReady = !auxiliaryInput;
    if (auxiliaryInput) {
      auxiliaryReady = auxiliaryBusIndex >= 0 && auxiliaryChannels > 0;
      if (auxiliaryReady) {
        if constexpr (std::is_same_v<Sample, Sample32>) {
          auxiliaryReady = processData.setChannelBuffers(kInput, auxiliaryBusIndex, auxiliaryPointers.data(), auxiliaryChannels);
        } else {
          auxiliaryReady = processData.setChannelBuffers64(kInput, auxiliaryBusIndex, auxiliaryPointers.data(), auxiliaryChannels);
        }
      }
    }
    if (!buffersReady || !auxiliaryReady) {
      processData.unprepare();
      error = "无法绑定 VST3 process buffers";
      return false;
    }
    processData.numSamples = frames;
    processData.processMode = processMode;
    processData.symbolicSampleSize = symbolicSampleSize;
    parameterChanges.clearQueue();
    if (offset == 0) {
      for (const auto& param : staticParams) {
        int32 index = 0;
        auto* queue = parameterChanges.addParameterData(param.id, index);
        if (queue && queue->addPoint(0, param.value, index) == kResultOk) appliedEvents++;
      }
    }
    for (const auto& param : timedParams) {
      if (param.time < static_cast<int64_t>(offset) || param.time >= static_cast<int64_t>(offset + frames)) continue;
      int32 index = 0;
      auto* queue = parameterChanges.addParameterData(param.id, index);
      if (queue && queue->addPoint(static_cast<int32>(param.time - offset), param.value, index) == kResultOk) appliedEvents++;
    }
    processData.inputParameterChanges = &parameterChanges;
    processData.processContext = &processContext;
    processContext.projectTimeSamples = static_cast<TSamples>(offset);
    processContext.projectTimeMusic = static_cast<TQuarterNotes>(offset) * 60.0 / (input.sampleRate * 120.0);
    if (processor.process(processData) != kResultOk) {
      processData.unprepare();
      error = "VST3 process 返回失败";
      return false;
    }
    for (int32 channel = 0; channel < outputChannels; channel++) {
      for (int32 frame = 0; frame < frames; frame++) {
        output.data[channel][offset + frame] = static_cast<Sample32>(outputBuffers[channel][frame]);
      }
    }
  }
  processData.unprepare();
  return true;
}

int render(const std::string& request, const std::string& responsePath) {
  try {
    const std::string plugin = firstChainObject(request);
    const std::string executable = jsonString(plugin, "executablePath");
    const std::string bundlePath = jsonString(plugin, "bundlePath", jsonString(plugin, "path"));
    const std::string inputPath = jsonString(request, "path");
    const std::string outputPath = jsonString(jsonObject(request, "output"), "path");
    const std::string actualInput = jsonString(jsonObject(request, "input"), "path", inputPath);
    const std::string auxiliaryPath = jsonString(jsonObject(request, "sidechainInput"), "path");
    if (executable.empty() || actualInput.empty() || outputPath.empty()) {
      writeText(responsePath, failureJson("VST3_RENDER_ARGUMENTS_INVALID", "缺少 executablePath、input.path 或 output.path"));
      return 0;
    }

    AudioFile input = readWav(actualInput);
    if (input.channels < 1 || input.channels > 2) {
      writeText(responsePath, failureJson("VST3_CHANNEL_LAYOUT_UNSUPPORTED", "第一版 VST3 宿主只支持 mono/stereo 输入"));
      return 0;
    }
    AudioFile auxiliaryInput;
    const AudioFile* auxiliaryInputPtr = nullptr;
    if (!auxiliaryPath.empty()) {
      auxiliaryInput = readWav(auxiliaryPath);
      if (auxiliaryInput.sampleRate != input.sampleRate || auxiliaryInput.frames() == 0) {
        writeText(responsePath, failureJson("VST3_SIDECHAIN_INPUT_INVALID", "Sidechain 输入必须与主输入使用相同采样率且包含音频帧"));
        return 0;
      }
      auxiliaryInputPtr = &auxiliaryInput;
    }
    std::string moduleError;
    auto module = VST3::Hosting::Module::create(bundlePath.empty() ? executable : bundlePath, moduleError);
    if (!module) {
      writeText(responsePath, failureJson("VST3_MODULE_LOAD_FAILED", moduleError));
      return 0;
    }
    auto classInfos = module->getFactory().classInfos();
    VST3::Hosting::ClassInfo selected;
    bool found = false;
    for (const auto& info : classInfos) {
      if (info.category() == kVstAudioEffectClass) {
        selected = info;
        found = true;
        break;
      }
    }
    if (!found) {
      writeText(responsePath, failureJson("VST3_AUDIO_CLASS_MISSING", "VST3 bundle 没有 Audio Module Class"));
      return 0;
    }

    HostApplication hostApplication;
    PluginContextFactory::instance().setPluginContext(&hostApplication);
    PlugProvider provider(module->getFactory(), selected, true);
    if (!provider.initialize()) {
      writeText(responsePath, failureJson("VST3_PLUGIN_INITIALIZE_FAILED", "VST3 component/controller 初始化失败"));
      return 0;
    }
    auto component = provider.getComponentPtr();
    auto processor = FUnknownPtr<IAudioProcessor>(component);
    if (!component || !processor) {
      writeText(responsePath, failureJson("VST3_AUDIO_PROCESSOR_MISSING", "VST3 插件未提供 IAudioProcessor"));
      return 0;
    }
    auto controller = provider.getControllerPtr();
    const std::vector<RenderParam> staticParams = parseStaticParams(plugin);
    const std::vector<RenderParam> timedParams = parseParamEvents(plugin);
    if (controller) {
      for (const auto& param : staticParams) controller->setParamNormalized(param.id, param.value);
    }

    component->setIoMode(kOfflineProcessing);
    const int32 inputBusCount = component->getBusCount(kAudio, kInput);
    const int32 outputBusCount = component->getBusCount(kAudio, kOutput);
    if (inputBusCount < 1 || outputBusCount < 1) {
      writeText(responsePath, failureJson("VST3_AUDIO_BUS_MISSING", "VST3 插件没有可用的 stereo audio bus"));
      return 0;
    }
    BusInfo inputInfo{};
    BusInfo outputInfo{};
    if (component->getBusInfo(kAudio, kInput, 0, inputInfo) != kResultOk || component->getBusInfo(kAudio, kOutput, 0, outputInfo) != kResultOk) {
      writeText(responsePath, failureJson("VST3_AUDIO_BUS_QUERY_FAILED", "无法读取 VST3 audio bus"));
      return 0;
    }
    int32 auxiliaryBusIndex = -1;
    BusInfo auxiliaryInfo{};
    for (int32 busIndex = 1; busIndex < inputBusCount; busIndex++) {
      BusInfo candidate{};
      if (component->getBusInfo(kAudio, kInput, busIndex, candidate) == kResultOk && candidate.busType == kAux) {
        auxiliaryBusIndex = busIndex;
        auxiliaryInfo = candidate;
        break;
      }
    }
    if (auxiliaryInputPtr && auxiliaryBusIndex < 0) {
      writeText(responsePath, failureJson("VST3_SIDECHAIN_BUS_MISSING", "请求了 Sidechain 输入，但插件没有可用的 kAux 输入 Bus"));
      return 0;
    }
    const int32 inputChannels = std::clamp(inputInfo.channelCount, 1, 2);
    const int32 outputChannels = std::clamp(outputInfo.channelCount, 1, 2);
    std::vector<SpeakerArrangement> inputArrangements(inputBusCount, SpeakerArr::kStereo);
    std::vector<SpeakerArrangement> outputArrangements(outputBusCount, SpeakerArr::kStereo);
    inputArrangements[0] = inputChannels == 1 ? SpeakerArr::kMono : SpeakerArr::kStereo;
    if (auxiliaryBusIndex >= 0) {
      const int32 auxiliaryChannels = std::clamp(auxiliaryInfo.channelCount, 1, 2);
      inputArrangements[auxiliaryBusIndex] = auxiliaryChannels == 1 ? SpeakerArr::kMono : SpeakerArr::kStereo;
    }
    outputArrangements[0] = outputChannels == 1 ? SpeakerArr::kMono : SpeakerArr::kStereo;
    if (processor->setBusArrangements(inputArrangements.data(), inputBusCount, outputArrangements.data(), outputBusCount) != kResultOk) {
      writeText(responsePath, failureJson("VST3_AUDIO_ARRANGEMENT_UNSUPPORTED", "VST3 插件拒绝当前 mono/stereo arrangement"));
      return 0;
    }
    const tresult activateInputResult = component->activateBus(kAudio, kInput, 0, true);
    const tresult activateOutputResult = component->activateBus(kAudio, kOutput, 0, true);
    const tresult activateAuxResult = auxiliaryBusIndex >= 0 ? component->activateBus(kAudio, kInput, auxiliaryBusIndex, true) : kResultOk;
    constexpr int32 blockSize = 512;
    const ProcessModes processMode = kOffline;
    const bool supportsSample32 = processor->canProcessSampleSize(kSample32) == kResultTrue;
    const bool supportsSample64 = processor->canProcessSampleSize(kSample64) == kResultTrue;
    if (!supportsSample32 && !supportsSample64) {
      writeText(responsePath, failureJson("VST3_SAMPLE_FORMAT_UNSUPPORTED", "插件不支持 32-bit 或 64-bit 浮点处理"));
      return 0;
    }
    const SymbolicSampleSizes symbolicSampleSize = supportsSample32 ? kSample32 : kSample64;
    ProcessSetup setup{processMode, symbolicSampleSize, blockSize, static_cast<SampleRate>(input.sampleRate)};
    const tresult setupResult = processor->setupProcessing(setup);
    if (setupResult != kResultOk) {
      std::ostringstream detail;
      detail << "VST3 setupProcessing 失败，result=" << setupResult << "，sampleRate=" << input.sampleRate << "，blockSize=" << blockSize;
      writeText(responsePath, failureJson("VST3_PROCESS_SETUP_FAILED", detail.str()));
      return 0;
    }
    const uint32_t latencySamples = processor->getLatencySamples();
    const tresult activeResult = component->setActive(true);
    if (activeResult != kResultOk) {
      std::ostringstream detail;
      detail << "VST3 setActive 失败，result=" << activeResult;
      writeText(responsePath, failureJson("VST3_PROCESS_ACTIVE_FAILED", detail.str()));
      return 0;
    }
    const tresult processingResult = processor->setProcessing(true);
    if (processingResult != kResultOk) {
      std::ostringstream detail;
      detail << "VST3 setProcessing 失败，result=" << processingResult
             << "，sample32=" << processor->canProcessSampleSize(kSample32)
             << "，sample64=" << processor->canProcessSampleSize(kSample64)
             << "，activateInput=" << activateInputResult
             << "，activateOutput=" << activateOutputResult;
      writeText(responsePath, failureJson("VST3_PROCESS_ENABLE_FAILED", detail.str()));
      return 0;
    }

    AudioFile output;
    output.format = 3;
    output.bits = 32;
    output.channels = static_cast<uint16_t>(outputChannels);
    output.sampleRate = input.sampleRate;
    output.data.assign(output.channels, std::vector<Sample32>(input.frames(), 0.0f));
    size_t appliedEvents = 0;
    std::string processError;
    const bool processed = supportsSample32
      ? processAudioBlocks<Sample32>(*processor, *component, input, output, auxiliaryInputPtr, auxiliaryBusIndex, inputChannels, outputChannels, processMode, staticParams, timedParams, appliedEvents, processError)
      : processAudioBlocks<Sample64>(*processor, *component, input, output, auxiliaryInputPtr, auxiliaryBusIndex, inputChannels, outputChannels, processMode, staticParams, timedParams, appliedEvents, processError);
    if (!processed) {
      processor->setProcessing(false);
      component->setActive(false);
      writeText(responsePath, failureJson("VST3_PROCESS_FAILED", processError));
      return 0;
    }
    processor->setProcessing(false);
    component->setActive(false);
    writeWavFloat32(outputPath, output);
    writeText(responsePath, successJson(outputPath, output.frames(), appliedEvents, controller ? controller->getParameterCount() : 0,
                                        output.channels, latencySamples, auxiliaryInputPtr != nullptr && auxiliaryBusIndex >= 0));
    return 0;
  } catch (const std::exception& error) {
    writeText(responsePath, failureJson("VST3_RENDER_EXCEPTION", error.what()));
    return 0;
  } catch (...) {
    writeText(responsePath, failureJson("VST3_RENDER_EXCEPTION", "VST3 host 发生未知异常"));
    return 0;
  }
}

int inspect(const std::string& executablePath) {
  try {
    std::string moduleError;
    auto module = VST3::Hosting::Module::create(executablePath, moduleError);
    if (!module) {
      std::cout << failureJson("VST3_MODULE_LOAD_FAILED", moduleError) << std::endl;
      return 0;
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
      std::cout << failureJson("VST3_AUDIO_CLASS_MISSING", "VST3 bundle 没有 Audio Module Class") << std::endl;
      return 0;
    }

    HostApplication hostApplication;
    PluginContextFactory::instance().setPluginContext(&hostApplication);
    PlugProvider provider(module->getFactory(), selected, true);
    if (!provider.initialize()) {
      std::cout << failureJson("VST3_PLUGIN_INITIALIZE_FAILED", "VST3 component/controller 初始化失败") << std::endl;
      return 0;
    }
    auto component = provider.getComponentPtr();
    auto controller = provider.getControllerPtr();
    if (!component) {
      std::cout << failureJson("VST3_COMPONENT_MISSING", "VST3 component 不可用") << std::endl;
      return 0;
    }

    std::ostringstream output;
    output << "{\"ok\":true,\"inputBuses\":[";
    const int32 inputBusCount = component->getBusCount(kAudio, kInput);
    for (int32 index = 0; index < inputBusCount; index++) {
      if (index) output << ',';
      BusInfo info{};
      const tresult result = component->getBusInfo(kAudio, kInput, index, info);
      output << "{\"index\":" << index << ",\"ok\":" << (result == kResultOk ? "true" : "false");
      if (result == kResultOk) {
        output << ",\"busType\":\"" << (info.busType == kAux ? "aux" : "main")
               << "\",\"channelCount\":" << info.channelCount
               << ",\"name\":\"" << jsonEscape(StringConvert::convert(info.name)) << "\"";
      }
      output << '}';
    }
    output << "],\"outputBuses\":[";
    const int32 outputBusCount = component->getBusCount(kAudio, kOutput);
    for (int32 index = 0; index < outputBusCount; index++) {
      if (index) output << ',';
      BusInfo info{};
      const tresult result = component->getBusInfo(kAudio, kOutput, index, info);
      output << "{\"index\":" << index << ",\"ok\":" << (result == kResultOk ? "true" : "false");
      if (result == kResultOk) {
        output << ",\"busType\":\"" << (info.busType == kAux ? "aux" : "main")
               << "\",\"channelCount\":" << info.channelCount
               << ",\"name\":\"" << jsonEscape(StringConvert::convert(info.name)) << "\"";
      }
      output << '}';
    }
    output << "],\"parameters\":[";
    const int32 parameterCount = controller ? controller->getParameterCount() : 0;
    for (int32 index = 0; index < parameterCount; index++) {
      ParameterInfo info{};
      if (!controller || controller->getParameterInfo(index, info) != kResultOk) continue;
      if (index) output << ',';
      output << "{\"id\":" << info.id
             << ",\"title\":\"" << jsonEscape(StringConvert::convert(info.title))
             << "\",\"units\":\"" << jsonEscape(StringConvert::convert(info.units))
             << "\",\"defaultNormalizedValue\":" << info.defaultNormalizedValue
             << ",\"stepCount\":" << info.stepCount
             << ",\"flags\":" << info.flags;
      if (controller && info.stepCount > 0 && info.stepCount <= 8) {
        String128 value0{};
        String128 value1{};
        controller->getParamStringByValue(info.id, 0.0, value0);
        controller->getParamStringByValue(info.id, 1.0, value1);
        output << ",\"value0\":\"" << jsonEscape(StringConvert::convert(value0))
               << "\",\"value1\":\"" << jsonEscape(StringConvert::convert(value1)) << "\"";
      }
      output << '}';
    }
    output << "]}";
    std::cout << output.str() << std::endl;
    return 0;
  } catch (const std::exception& error) {
    std::cout << failureJson("VST3_INSPECT_EXCEPTION", error.what()) << std::endl;
    return 0;
  }
}

}  // namespace

int runVst3RenderRequest(const char* requestPath, const char* responsePath) {
  return render(readText(requestPath), responsePath);
}

int runVst3Inspect(const char* executablePath) {
  return inspect(executablePath ? executablePath : "");
}
