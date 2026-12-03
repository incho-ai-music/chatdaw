#include "realtime.h"

#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/ivstprocesscontext.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/processdata.h"

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <map>
#include <regex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <type_traits>
#include <vector>

#include <unistd.h>

namespace {

using namespace Steinberg;
using namespace Steinberg::Vst;

constexpr int kProtocolInputFd = 3;
constexpr int kProtocolOutputFd = 4;
constexpr uint32_t kMaxPayloadBytes = 16u * 1024u * 1024u;
constexpr unsigned char kMagic[4] = {'C', 'D', 'V', '3'};

enum MessageType : uint32_t {
  kAudioInput = 1,
  kParameterUpdate = 2,
  kStop = 3,
  kReady = 101,
  kAudioOutput = 102,
  kState = 103,
  kError = 199,
};

struct Message {
  uint32_t type = 0;
  std::vector<uint8_t> payload;
};

bool readExact(int fd, void* target, size_t size) {
  auto* bytes = static_cast<uint8_t*>(target);
  size_t offset = 0;
  while (offset < size) {
    const ssize_t count = ::read(fd, bytes + offset, size - offset);
    if (count == 0) return false;
    if (count < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    offset += static_cast<size_t>(count);
  }
  return true;
}

bool writeExact(int fd, const void* source, size_t size) {
  const auto* bytes = static_cast<const uint8_t*>(source);
  size_t offset = 0;
  while (offset < size) {
    const ssize_t count = ::write(fd, bytes + offset, size - offset);
    if (count < 0) {
      if (errno == EINTR) continue;
      return false;
    }
    offset += static_cast<size_t>(count);
  }
  return true;
}

uint32_t readU32LE(const uint8_t* bytes) {
  return static_cast<uint32_t>(bytes[0]) |
         (static_cast<uint32_t>(bytes[1]) << 8) |
         (static_cast<uint32_t>(bytes[2]) << 16) |
         (static_cast<uint32_t>(bytes[3]) << 24);
}

void writeU32LE(uint8_t* bytes, uint32_t value) {
  bytes[0] = static_cast<uint8_t>(value & 0xff);
  bytes[1] = static_cast<uint8_t>((value >> 8) & 0xff);
  bytes[2] = static_cast<uint8_t>((value >> 16) & 0xff);
  bytes[3] = static_cast<uint8_t>((value >> 24) & 0xff);
}

bool readMessage(Message& message) {
  uint8_t header[12]{};
  if (!readExact(kProtocolInputFd, header, sizeof(header))) return false;
  if (std::memcmp(header, kMagic, sizeof(kMagic)) != 0) throw std::runtime_error("实时协议 magic 不匹配");
  message.type = readU32LE(header + 4);
  const uint32_t length = readU32LE(header + 8);
  if (length > kMaxPayloadBytes) throw std::runtime_error("实时协议 payload 过大");
  message.payload.assign(length, 0);
  if (length && !readExact(kProtocolInputFd, message.payload.data(), length)) {
    throw std::runtime_error("实时协议 payload 读取失败");
  }
  return true;
}

bool writeMessage(uint32_t type, const void* data, size_t size) {
  if (size > kMaxPayloadBytes) return false;
  uint8_t header[12]{};
  std::memcpy(header, kMagic, sizeof(kMagic));
  writeU32LE(header + 4, type);
  writeU32LE(header + 8, static_cast<uint32_t>(size));
  if (!writeExact(kProtocolOutputFd, header, sizeof(header))) return false;
  return size == 0 || writeExact(kProtocolOutputFd, data, size);
}

bool writeTextMessage(uint32_t type, const std::string& text) {
  return writeMessage(type, text.data(), text.size());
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

uint32_t parseParamId(const std::string& raw) {
  try {
    const unsigned long long value = std::stoull(raw);
    if (value > std::numeric_limits<uint32_t>::max()) return kNoParamId;
    return static_cast<uint32_t>(value);
  } catch (...) {
    return kNoParamId;
  }
}

std::map<ParamID, ParamValue> parseParams(const std::string& json) {
  const std::regex pattern("\\\"([^\\\"]+)\\\"\\s*:\\s*(-?(?:[0-9]+(?:\\.[0-9]*)?|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?)");
  std::map<ParamID, ParamValue> result;
  for (std::sregex_iterator it(json.begin(), json.end(), pattern), end; it != end; ++it) {
    const ParamID id = parseParamId((*it)[1].str());
    if (id == kNoParamId) continue;
    try {
      result[id] = std::clamp(std::stod((*it)[2].str()), 0.0, 1.0);
    } catch (...) {}
  }
  return result;
}

template <typename Sample>
class RealtimeProcessor {
 public:
  RealtimeProcessor(IComponent& component, IAudioProcessor& processor, IEditController* controller,
                    int browserChannels, int inputChannels, int outputChannels, int blockFrames, double sampleRate)
      : component_(component), processor_(processor), controller_(controller), browserChannels_(browserChannels),
        inputChannels_(inputChannels), outputChannels_(outputChannels), blockFrames_(blockFrames), sampleRate_(sampleRate),
        processData_(), parameterChanges_(64),
        inputBuffers_(inputChannels, std::vector<Sample>(blockFrames, 0)),
        outputBuffers_(outputChannels, std::vector<Sample>(blockFrames, 0)),
        inputPointers_(inputChannels, nullptr), outputPointers_(outputChannels, nullptr) {
    constexpr int32 symbolicSampleSize = std::is_same_v<Sample, Sample32> ? kSample32 : kSample64;
    if (!processData_.prepare(component_, 0, symbolicSampleSize)) {
      throw std::runtime_error("无法创建 VST3 realtime process buffers");
    }
    for (int channel = 0; channel < inputChannels_; channel++) inputPointers_[channel] = inputBuffers_[channel].data();
    for (int channel = 0; channel < outputChannels_; channel++) outputPointers_[channel] = outputBuffers_[channel].data();
    const bool buffersReady = [&]() {
      if constexpr (std::is_same_v<Sample, Sample32>) {
        return processData_.setChannelBuffers(kInput, 0, inputPointers_.data(), inputChannels_) &&
               processData_.setChannelBuffers(kOutput, 0, outputPointers_.data(), outputChannels_);
      } else {
        return processData_.setChannelBuffers64(kInput, 0, inputPointers_.data(), inputChannels_) &&
               processData_.setChannelBuffers64(kOutput, 0, outputPointers_.data(), outputChannels_);
      }
    }();
    if (!buffersReady) {
      processData_.unprepare();
      throw std::runtime_error("无法绑定 VST3 realtime process buffers");
    }
    processContext_.sampleRate = sampleRate_;
    processContext_.tempo = 120.0;
    processContext_.state = ProcessContext::kTempoValid | ProcessContext::kProjectTimeMusicValid;
  }

  ~RealtimeProcessor() { processData_.unprepare(); }

  void setParams(const std::map<ParamID, ParamValue>& params) {
    for (const auto& [id, value] : params) {
      pendingParams_[id] = value;
      if (controller_) controller_->setParamNormalized(id, value);
    }
  }

  std::vector<float> process(const float* interleaved, size_t sampleCount) {
    const size_t expected = static_cast<size_t>(blockFrames_ * browserChannels_);
    if (sampleCount != expected) throw std::runtime_error("实时音频 block 长度不匹配");
    for (int channel = 0; channel < inputChannels_; channel++) {
      const int sourceChannel = std::min(channel, browserChannels_ - 1);
      for (int frame = 0; frame < blockFrames_; frame++) {
        inputBuffers_[channel][frame] = static_cast<Sample>(interleaved[frame * browserChannels_ + sourceChannel]);
      }
    }
    for (auto& channel : outputBuffers_) std::fill(channel.begin(), channel.end(), static_cast<Sample>(0));

    parameterChanges_.clearQueue();
    for (const auto& [id, value] : pendingParams_) {
      int32 index = 0;
      auto* queue = parameterChanges_.addParameterData(id, index);
      if (queue) queue->addPoint(0, value, index);
    }
    pendingParams_.clear();

    constexpr int32 symbolicSampleSize = std::is_same_v<Sample, Sample32> ? kSample32 : kSample64;
    processData_.numSamples = blockFrames_;
    processData_.processMode = kRealtime;
    processData_.symbolicSampleSize = symbolicSampleSize;
    processData_.inputParameterChanges = &parameterChanges_;
    processData_.processContext = &processContext_;
    processContext_.projectTimeSamples = projectTimeSamples_;
    processContext_.projectTimeMusic = static_cast<TQuarterNotes>(projectTimeSamples_) * 60.0 / (sampleRate_ * 120.0);
    const tresult result = processor_.process(processData_);
    if (result != kResultOk) throw std::runtime_error("VST3 realtime process 返回失败");
    projectTimeSamples_ += blockFrames_;

    std::vector<float> output(static_cast<size_t>(blockFrames_ * browserChannels_), 0.0f);
    for (int frame = 0; frame < blockFrames_; frame++) {
      for (int channel = 0; channel < browserChannels_; channel++) {
        const int sourceChannel = std::min(channel, outputChannels_ - 1);
        const double value = static_cast<double>(outputBuffers_[sourceChannel][frame]);
        output[frame * browserChannels_ + channel] = std::isfinite(value) ? static_cast<float>(value) : 0.0f;
      }
    }
    return output;
  }

 private:
  IComponent& component_;
  IAudioProcessor& processor_;
  IEditController* controller_ = nullptr;
  int browserChannels_ = 2;
  int inputChannels_ = 2;
  int outputChannels_ = 2;
  int blockFrames_ = 128;
  double sampleRate_ = 44100.0;
  HostProcessData processData_;
  ParameterChanges parameterChanges_;
  ProcessContext processContext_{};
  std::vector<std::vector<Sample>> inputBuffers_;
  std::vector<std::vector<Sample>> outputBuffers_;
  std::vector<Sample*> inputPointers_;
  std::vector<Sample*> outputPointers_;
  std::map<ParamID, ParamValue> pendingParams_;
  TSamples projectTimeSamples_ = 0;
};

}  // namespace

int runVst3Realtime(const char* bundlePathRaw, double sampleRate, int channels, int blockFrames) {
  try {
    const std::string bundlePath = bundlePathRaw ? bundlePathRaw : "";
    if (bundlePath.empty()) throw std::runtime_error("VST3 realtime 缺少 bundle path");
    if (!(sampleRate >= 8000.0 && sampleRate <= 384000.0)) throw std::runtime_error("VST3 realtime sampleRate 无效");
    if (channels < 1 || channels > 2) throw std::runtime_error("VST3 realtime 第一版只支持 mono/stereo");
    if (blockFrames < 32 || blockFrames > 2048) throw std::runtime_error("VST3 realtime blockFrames 无效");

    std::string moduleError;
    auto module = VST3::Hosting::Module::create(bundlePath, moduleError);
    if (!module) throw std::runtime_error("VST3 module load failed: " + moduleError);

    VST3::Hosting::ClassInfo selected;
    bool found = false;
    for (const auto& info : module->getFactory().classInfos()) {
      if (info.category() == kVstAudioEffectClass) {
        selected = info;
        found = true;
        break;
      }
    }
    if (!found) throw std::runtime_error("VST3 bundle 没有 Audio Effect Class");

    HostApplication hostApplication;
    PluginContextFactory::instance().setPluginContext(&hostApplication);
    PlugProvider provider(module->getFactory(), selected, true);
    if (!provider.initialize()) throw std::runtime_error("VST3 component/controller 初始化失败");
    auto component = provider.getComponentPtr();
    auto processor = FUnknownPtr<IAudioProcessor>(component);
    auto controller = provider.getControllerPtr();
    if (!component || !processor) throw std::runtime_error("VST3 插件未提供 IAudioProcessor");

    component->setIoMode(kSimple);
    const int32 inputBusCount = component->getBusCount(kAudio, kInput);
    const int32 outputBusCount = component->getBusCount(kAudio, kOutput);
    if (inputBusCount < 1 || outputBusCount < 1) throw std::runtime_error("VST3 插件没有主音频 Bus");
    BusInfo inputInfo{};
    BusInfo outputInfo{};
    if (component->getBusInfo(kAudio, kInput, 0, inputInfo) != kResultOk ||
        component->getBusInfo(kAudio, kOutput, 0, outputInfo) != kResultOk) {
      throw std::runtime_error("无法读取 VST3 主音频 Bus");
    }
    const int32 inputChannels = std::clamp(inputInfo.channelCount, 1, 2);
    const int32 outputChannels = std::clamp(outputInfo.channelCount, 1, 2);
    std::vector<SpeakerArrangement> inputArrangements(inputBusCount, SpeakerArr::kStereo);
    std::vector<SpeakerArrangement> outputArrangements(outputBusCount, SpeakerArr::kStereo);
    inputArrangements[0] = inputChannels == 1 ? SpeakerArr::kMono : SpeakerArr::kStereo;
    outputArrangements[0] = outputChannels == 1 ? SpeakerArr::kMono : SpeakerArr::kStereo;
    if (processor->setBusArrangements(inputArrangements.data(), inputBusCount,
                                      outputArrangements.data(), outputBusCount) != kResultOk) {
      throw std::runtime_error("VST3 插件拒绝 realtime mono/stereo arrangement");
    }
    if (component->activateBus(kAudio, kInput, 0, true) != kResultOk ||
        component->activateBus(kAudio, kOutput, 0, true) != kResultOk) {
      throw std::runtime_error("VST3 realtime 主音频 Bus 激活失败");
    }

    const bool supportsSample32 = processor->canProcessSampleSize(kSample32) == kResultTrue;
    const bool supportsSample64 = processor->canProcessSampleSize(kSample64) == kResultTrue;
    if (!supportsSample32 && !supportsSample64) throw std::runtime_error("插件不支持 32-bit 或 64-bit 浮点处理");
    const SymbolicSampleSizes sampleSize = supportsSample32 ? kSample32 : kSample64;
    ProcessSetup setup{kRealtime, sampleSize, blockFrames, static_cast<SampleRate>(sampleRate)};
    if (processor->setupProcessing(setup) != kResultOk) throw std::runtime_error("VST3 realtime setupProcessing 失败");
    const uint32_t latencySamples = processor->getLatencySamples();
    if (component->setActive(true) != kResultOk) throw std::runtime_error("VST3 realtime setActive 失败");
    if (processor->setProcessing(true) != kResultOk) {
      component->setActive(false);
      throw std::runtime_error("VST3 realtime setProcessing 失败");
    }

    std::ostringstream ready;
    ready << "{\"ok\":true,\"sampleRate\":" << sampleRate
          << ",\"channels\":" << channels
          << ",\"blockFrames\":" << blockFrames
          << ",\"inputChannels\":" << inputChannels
          << ",\"outputChannels\":" << outputChannels
          << ",\"latencySamples\":" << latencySamples
          << ",\"sampleSize\":" << (supportsSample32 ? 32 : 64) << "}";
    if (!writeTextMessage(kReady, ready.str())) {
      processor->setProcessing(false);
      component->setActive(false);
      return 2;
    }

    if (supportsSample32) {
      RealtimeProcessor<Sample32> realtime(*component, *processor, controller, channels, inputChannels, outputChannels, blockFrames, sampleRate);
      Message message;
      while (readMessage(message)) {
        if (message.type == kStop) break;
        if (message.type == kParameterUpdate) {
          const std::string json(message.payload.begin(), message.payload.end());
          realtime.setParams(parseParams(json));
          writeTextMessage(kState, "{\"ok\":true}");
          continue;
        }
        if (message.type != kAudioInput) continue;
        if (message.payload.size() % sizeof(float) != 0) throw std::runtime_error("VST3 realtime audio payload 非 Float32");
        const size_t sampleCount = message.payload.size() / sizeof(float);
        std::vector<float> samples(sampleCount);
        if (!message.payload.empty()) std::memcpy(samples.data(), message.payload.data(), message.payload.size());
        const std::vector<float> output = realtime.process(samples.data(), sampleCount);
        if (!writeMessage(kAudioOutput, output.data(), output.size() * sizeof(float))) break;
      }
    } else {
      RealtimeProcessor<Sample64> realtime(*component, *processor, controller, channels, inputChannels, outputChannels, blockFrames, sampleRate);
      Message message;
      while (readMessage(message)) {
        if (message.type == kStop) break;
        if (message.type == kParameterUpdate) {
          const std::string json(message.payload.begin(), message.payload.end());
          realtime.setParams(parseParams(json));
          writeTextMessage(kState, "{\"ok\":true}");
          continue;
        }
        if (message.type != kAudioInput) continue;
        if (message.payload.size() % sizeof(float) != 0) throw std::runtime_error("VST3 realtime audio payload 非 Float32");
        const size_t sampleCount = message.payload.size() / sizeof(float);
        std::vector<float> samples(sampleCount);
        if (!message.payload.empty()) std::memcpy(samples.data(), message.payload.data(), message.payload.size());
        const std::vector<float> output = realtime.process(samples.data(), sampleCount);
        if (!writeMessage(kAudioOutput, output.data(), output.size() * sizeof(float))) break;
      }
    }

    processor->setProcessing(false);
    component->setActive(false);
    return 0;
  } catch (const std::exception& error) {
    const std::string payload = std::string("{\"ok\":false,\"error\":\"") + jsonEscape(error.what()) + "\"}";
    writeTextMessage(kError, payload);
    return 1;
  } catch (...) {
    writeTextMessage(kError, "{\"ok\":false,\"error\":\"VST3 realtime unknown exception\"}");
    return 1;
  }
}
