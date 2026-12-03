import AudioToolbox
import AVFoundation

struct OfflineParameterAutomation {
    private struct Event {
        let frame: AVAudioFramePosition
        let order: Int
        let parameter: AUParameter
        let value: AUValue
    }

    private var events: [Event] = []
    private var cursor = 0
    var appliedCount: Int { cursor }

    init(chain: [[String: Any]], effects: [AVAudioUnit], frameLimit: AVAudioFramePosition) throws {
        for (index, effect) in chain.enumerated() {
            guard let rawEvents = effect["paramEvents"] else { continue }
            guard let items = rawEvents as? [[String: Any]], effects.indices.contains(index) else {
                throw HostError.message("AU_PARAM_EVENT_INVALID: paramEvents 必须为参数事件数组")
            }
            for item in items {
                guard let id = item["id"] as? String, let address = UInt64(id),
                      let time = numericValue(item["time"] ?? -1), time.isFinite,
                      time >= 0, time < Double(frameLimit), time.rounded(.down) == time,
                      let value = numericValue(item["value"] ?? ""), value.isFinite,
                      let parameter = effects[index].auAudioUnit.parameterTree?.parameter(withAddress: address)
                else {
                    throw HostError.message("AU_PARAM_EVENT_INVALID: 参数地址、采样帧或数值无效")
                }
                guard parameter.flags.contains(.flag_IsWritable) else {
                    throw HostError.message("AU_PARAM_EVENT_READ_ONLY: 参数不可写入")
                }
                guard !parameter.flags.contains(.flag_NonRealTime) else {
                    throw HostError.message("AU_PARAM_EVENT_NON_REALTIME: 参数不适合实时变化，请使用静态参数")
                }
                let clamped = min(Double(parameter.maxValue), max(Double(parameter.minValue), value))
                events.append(Event(frame: AVAudioFramePosition(time), order: events.count, parameter: parameter, value: AUValue(clamped)))
            }
        }
        events.sort { $0.frame == $1.frame ? $0.order < $1.order : $0.frame < $1.frame }
    }

    mutating func apply(upTo frame: AVAudioFramePosition) {
        while cursor < events.count && events[cursor].frame <= frame {
            events[cursor].parameter.value = events[cursor].value
            cursor += 1
        }
    }

    func nextBoundary(or end: AVAudioFramePosition) -> AVAudioFramePosition {
        cursor < events.count ? min(end, events[cursor].frame) : end
    }
}
