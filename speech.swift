import Foundation
import Speech
import AVFAudio

// SpeechAnalyzer runs on device. Do not request a model download or a microphone.
if #available(macOS 26, *) {
    let locales = await SpeechTranscriber.installedLocales
    if CommandLine.arguments.count == 1 {
        print(locales.map { $0.identifier.replacingOccurrences(of: "_", with: "-") }.joined(separator: ","))
        exit(0)
    }
    guard CommandLine.arguments.count == 3,
          let locale = locales.first(where: { $0.identifier.replacingOccurrences(of: "_", with: "-").lowercased() == CommandLine.arguments[1].lowercased() }) else { exit(2) }
    let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let audio = try AVAudioFile(forReading: URL(fileURLWithPath: CommandLine.arguments[2]))
    let output = Task {
        var text = ""
        for try await result in transcriber.results where result.isFinal { text += String(result.text.characters) }
        return text
    }
    if let end = try await analyzer.analyzeSequence(from: audio) {
        try await analyzer.finalizeAndFinish(through: end)
        print(try await output.value)
    } else { exit(3) }
} else { exit(2) }
