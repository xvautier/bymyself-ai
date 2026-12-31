import CNarrativeKernel
import Darwin
import Foundation
import JavaScriptCore

/// A one-shot inference session. The selected weights and the draft never enter VaultContents.
public enum ProjectNarrative {
    public struct Paragraph: Sendable {
        public let text: String
        public let sources: [ProjectBrief.Citation]
    }

    /// A snapshot of one model pass. Completion precedes the draft's citation and content checks.
    /// The assistant prefill belongs to the prompt. Only generated tokens appear in the response.
    public struct Activity: Sendable, Equatable {
        public let index: Int
        public let total: Int
        public let prompt: String
        public let inputTokens: Int
        public let response: String
        public let outputTokens: Int
        public let isComplete: Bool

        public init(index: Int, total: Int, prompt: String, inputTokens: Int,
                    response: String, outputTokens: Int, isComplete: Bool) {
            self.index = index
            self.total = total
            self.prompt = prompt
            self.inputTokens = inputTokens
            self.response = response
            self.outputTokens = outputTokens
            self.isComplete = isComplete
        }
    }

    public enum Failure: LocalizedError, Equatable {
        case noEvidence, file, format, runtime, uncited

        public var errorDescription: String? {
            switch self {
            case .noEvidence: "Add conversations with relevant passages to this project first."
            case .file: "Choose a readable, fully downloaded model on a local volume outside cloud storage."
            case .format: "Choose a complete Qwen2.5 1.5B Instruct Q4_K_M GGUF file."
            case .runtime: "Couldn’t run the embedded model. Check available memory and try again."
            case .uncited: "The model did not produce a draft with usable sources. Review Highlights or try different evidence."
            }
        }
    }

    public static func generate(
        file: URL, brief: ProjectBrief.Result,
        activity: (@Sendable (Activity) -> Void)? = nil,
        progress: @Sendable (String, Int, Int) -> Void
    ) throws -> [Paragraph] {
        try Task.checkCancellation()
        guard !brief.timeline.isEmpty || !brief.highlights.isEmpty else { throw Failure.noEvidence }
        guard file.isFileURL, file.host == nil || file.host == "" || file.host == "localhost" else { throw Failure.file }
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        do {
            return try LocalScanner.withoutCloudDownloads {
                try autoreleasepool { try run(file: file, brief: brief, activity: activity, progress: progress) }
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch let failure as Failure {
            throw failure
        } catch {
            throw Failure.file
        }
    }

    private static func run(
        file: URL, brief: ProjectBrief.Result,
        activity: (@Sendable (Activity) -> Void)?,
        progress: @Sendable (String, Int, Int) -> Void
    ) throws -> [Paragraph] {
        guard !LocalScanner.isCloudStorage(file.standardizedFileURL) else { throw Failure.file }
        let fd = open(file.path, O_RDONLY | O_NONBLOCK | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { throw Failure.file }
        defer { close(fd) }
        var info = stat()
        var volume = statfs()
        var path = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        guard fstat(fd, &info) == 0, info.st_mode & S_IFMT == S_IFREG,
              info.st_flags & UInt32(SF_DATALESS) == 0,
              fstatfs(fd, &volume) == 0, volume.f_flags & UInt32(MNT_LOCAL) != 0,
              fcntl(fd, F_GETPATH, &path) == 0,
              !LocalScanner.isCloudStorage(URL(fileURLWithFileSystemRepresentation: path, isDirectory: false, relativeTo: nil))
        else { throw Failure.file }
        let size = Int(info.st_size)
        guard size > 850 * 1024 * 1024 && size < 1250 * 1024 * 1024 else { throw Failure.format }
        progress("loading", 0, size)
        guard let context = JSContext(),
              let modelURL = CoreResources.url(forResource: "NarrativeModel", withExtension: "js"),
              let driverURL = CoreResources.url(forResource: "ProjectNarrative", withExtension: "js"),
              let model = try? String(contentsOf: modelURL, encoding: .utf8),
              let driver = try? String(contentsOf: driverURL, encoding: .utf8),
              let api = context.evaluateScript(model + "\n" + driver + "\nProjectNarrative"),
              context.exception == nil else { throw Failure.runtime }

        var citations: [ProjectBrief.Citation] = []
        func groups(_ values: [ProjectBrief.Group]) -> [[String: Any]] {
            values.compactMap { group in
                guard let first = group.sources.first else { return nil }
                let start = citations.count
                citations.append(contentsOf: group.sources)
                var row: [String: Any] = [
                    "quote": first.quote, "role": first.role,
                    "kind": group.decision.isEmpty ? first.kind : group.decision,
                    "refs": Array(start..<citations.count)
                ]
                if let date = first.timestamp { row["timestamp"] = date.timeIntervalSince1970 * 1000 }
                return row
            }
        }
        let input = ["timeline": groups(brief.timeline), "highlights": groups(brief.highlights)]
        let headerSize = 12 * 1024 * 1024
        guard let header = context.evaluateScript("new Uint8Array(NarrativeModel.headerBytes)") else {
            throw Failure.runtime
        }
        try withBytes(header, minimum: headerSize) { destination in
            try readFile(fd, from: 0, length: headerSize, into: destination)
        }
        try Task.checkCancellation()
        guard let plan = api.invokeMethod("plan", withArguments: [header, size, input]),
              context.exception == nil, !plan.isUndefined else { throw classify(context) }
        guard let start = plan.forProperty("start")?.toInt32(), start > 0, start <= headerSize,
              let tensors = plan.forProperty("tensors")?.toArray() as? [[String: Int]],
              let prompts = plan.forProperty("prompts")?.toArray() as? [[Int]],
              let capacity = plan.forProperty("context")?.toInt32(),
              let limit = plan.forProperty("maxOutput")?.toInt32()
        else { throw Failure.format }

        // A private copy stays valid if another process truncates the original file.
        let length = size - Int(start)
        guard let payload = malloc(length) else { throw Failure.runtime }
        defer { free(payload) }
        var cursor = 0
        while cursor < length {
            try Task.checkCancellation()
            let count = min(8 * 1024 * 1024, length - cursor)
            try readFile(fd, from: Int(start) + cursor, length: count, into: payload + cursor)
            cursor += count
            progress("loading", Int(start) + cursor, size)
        }
        var after = stat()
        guard fstat(fd, &after) == 0, after.st_size == info.st_size, after.st_mtimespec.tv_sec == info.st_mtimespec.tv_sec,
              after.st_mtimespec.tv_nsec == info.st_mtimespec.tv_nsec else { throw Failure.file }
        guard let kernel = bm_narrative_create(payload, length, 151936, capacity) else { throw Failure.runtime }
        defer { bm_narrative_destroy(kernel) }
        for tensor in tensors {
            guard let layer = tensor["block"], let slot = tensor["slot"], let type = tensor["type"],
                  let offset = tensor["offset"], offset >= 0, offset < length,
                  bm_narrative_tensor(kernel, Int32(layer), Int32(slot), UInt32(offset), Int32(type)) == 1
            else { throw Failure.format }
        }

        var output: [[Int]] = []
        for (index, prompt) in prompts.enumerated() {
            try Task.checkCancellation()
            var position = 0
            var ids: [Int] = []
            // Inspect the IDs actually passed to the kernel, after evidence selection and truncation.
            let inputText = activity == nil ? "" : try decode(prompt, using: "decodePrompt", plan: plan)
            func emit(complete: Bool) throws {
                guard let activity else { return }
                let response = try decode(ids, using: "decode", plan: plan)
                activity(Activity(index: index + 1, total: prompts.count, prompt: inputText,
                                  inputTokens: prompt.count, response: response,
                                  outputTokens: ids.count, isComplete: complete))
            }
            try emit(complete: false)
            while ids.count < limit {
                try Task.checkCancellation()
                let reading = position < prompt.count
                let batch = reading ? prompt[position..<min(position + 16, prompt.count)].map { Int32($0) }
                    : [Int32(ids[ids.count - 1])]
                guard bm_narrative_begin(kernel, Int32(position), Int32(batch.count), batch) == 1
                else { throw Failure.runtime }
                while true {
                    try Task.checkCancellation()
                    let remaining = bm_narrative_step(kernel)
                    guard remaining >= 0 else { throw Failure.runtime }
                    if remaining == 0 { break }
                }
                position += batch.count
                let select = position >= prompt.count
                let next = bm_narrative_finish(kernel, select ? 1 : 0)
                guard next >= 0 else { throw Failure.runtime }
                if reading { progress("reading", position, prompt.count) }
                if !select { continue }
                if next >= 151643 { break }
                ids.append(Int(next))
                try emit(complete: false)
                progress("writing", ids.count, Int(limit))
                let suffix = ids.count > 1 ? [Int(next), ids[ids.count - 2]] : [Int(next)]
                guard let stop = plan.invokeMethod("stop", withArguments: suffix), context.exception == nil
                else { throw Failure.runtime }
                if stop.toBool() { break }
            }
            try emit(complete: true)
            output.append(ids)
        }

        try Task.checkCancellation()
        guard let paragraphs = plan.invokeMethod("complete", withArguments: [output])?.toArray() as? [[String: Any]],
              !paragraphs.isEmpty, context.exception == nil else { throw classify(context) }
        return try paragraphs.map { row in
            guard let text = row["text"] as? String, !text.isEmpty,
                  let refs = row["refs"] as? [Int], !refs.isEmpty, refs.allSatisfy(citations.indices.contains)
            else { throw Failure.uncited }
            return Paragraph(text: text, sources: refs.map { citations[$0] })
        }
    }

    private static func decode(_ ids: [Int], using method: String, plan: JSValue) throws -> String {
        guard let value = plan.invokeMethod(method, withArguments: [ids]),
              value.isString, let text = value.toString() else { throw Failure.runtime }
        return text
    }

    private static func classify(_ context: JSContext) -> Failure {
        let message = context.exception?.forProperty("message")?.toString()
        if message == Failure.format.errorDescription { return .format }
        if message == Failure.uncited.errorDescription { return .uncited }
        return .runtime
    }

    // JavaScriptCore's borrowed pointer is valid only until the next JavaScriptCore call.
    private static func withBytes(
        _ array: JSValue, minimum: Int, _ body: (UnsafeMutableRawPointer) throws -> Void
    ) throws {
        guard let js = array.context.jsGlobalContextRef,
              JSObjectGetTypedArrayByteOffset(js, array.jsValueRef, nil) == 0,
              JSObjectGetTypedArrayByteLength(js, array.jsValueRef, nil) >= minimum,
              let pointer = JSObjectGetTypedArrayBytesPtr(js, array.jsValueRef, nil)
        else { throw Failure.runtime }
        try withExtendedLifetime(array) { try body(pointer) }
    }

    private static func readFile(_ fd: Int32, from offset: Int, length: Int, into destination: UnsafeMutableRawPointer) throws {
        var read = 0
        while read < length {
            try Task.checkCancellation()
            let count = pread(fd, destination + read, length - read, off_t(offset + read))
            if count == -1 && errno == EINTR { continue }
            guard count > 0 else { throw Failure.file }
            read += count
        }
    }
}
