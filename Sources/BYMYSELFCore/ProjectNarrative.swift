import CNarrativeKernel
import Darwin
import Foundation
import JavaScriptCore

/// Local CPU inference. Loaded weights, prompts and responses never enter VaultContents.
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
        public let cleaned: Bool
        public let truncated: Bool
        public let preview: String

        public init(index: Int, total: Int, prompt: String, inputTokens: Int,
                    response: String, outputTokens: Int, isComplete: Bool,
                    cleaned: Bool = false, truncated: Bool = false, preview: String = "") {
            self.index = index
            self.total = total
            self.prompt = prompt
            self.inputTokens = inputTokens
            self.response = response
            self.outputTokens = outputTokens
            self.isComplete = isComplete
            self.cleaned = cleaned
            self.truncated = truncated
            self.preview = preview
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
        return try autoreleasepool {
            let runtime = try load(file: file, method: "plan", input: input, progress: progress)
            let plan = runtime.plan
            guard let prompts = plan.forProperty("prompts")?.toArray() as? [[Int]], !prompts.isEmpty
            else { throw Failure.runtime }
            var output: [[Int]] = []
            for (index, prompt) in prompts.enumerated() {
                output.append(try infer(runtime, prompt: prompt, index: index + 1, total: prompts.count,
                                        activity: activity, progress: progress))
            }

            try Task.checkCancellation()
            guard let paragraphs = plan.invokeMethod("complete", withArguments: [output])?.toArray() as? [[String: Any]],
                  !paragraphs.isEmpty, runtime.context.exception == nil else { throw classify(runtime.context) }
            return try paragraphs.map { row in
                guard let text = row["text"] as? String, !text.isEmpty,
                      let refs = row["refs"] as? [Int], !refs.isEmpty, refs.allSatisfy(citations.indices.contains)
                else { throw Failure.uncited }
                return Paragraph(text: text, sources: refs.map { citations[$0] })
            }
        }
    }

    public struct Classification: Sendable, Equatable {
        public let tags: [String]
        public let inputTokens: Int
        public let outputTokens: Int
        public let truncated: Bool
        public let invalidOutput: Bool
        public let cleaned: Bool
        public let skipped: Bool
    }

    /// Own one classifier per run, isolated to a serial worker. No file access after initialization.
    public final class Classifier {
        private let runtime: Runtime
        private let labels: Set<String>
        private var prefix: [Int] = []

        public init(file: URL, progress: @Sendable (String, Int, Int) -> Void) throws {
            try Task.checkCancellation()
            let vocabulary = LocalTagger.availableTags
            guard !vocabulary.isEmpty else { throw Failure.runtime }
            labels = Set(vocabulary)
            runtime = try load(file: file, method: "classificationPlan", input: vocabulary, progress: progress)
        }

        init(file: URL, projectProfile: String) throws {
            try Task.checkCancellation()
            labels = ["Yes","No","Maybe"]
            runtime = try load(file: file, method: "matchPlan", input: projectProfile, progress: { _,_,_ in })
        }

        public func classify(
            _ text: String, reducedCPU: Bool = false, activity: (@Sendable (Activity) -> Void)? = nil
        ) throws -> Classification {
            try Task.checkCancellation()
            // This classifier owns one native handle. Prior synchronous
            // matrix jobs have returned before the next message begins.
            bm_narrative_set_reduced_cpu(runtime.kernel, reducedCPU ? 1 : 0)
            return try autoreleasepool {
                let plan = runtime.plan
                guard let prompt = plan.invokeMethod("prompt", withArguments: [text])?.toArray() as? [Int],
                      let truncated = plan.forProperty("truncated"), truncated.isBoolean,
                      let cleaned = plan.forProperty("cleaned"), cleaned.isBoolean,
                      let preview = plan.forProperty("preview"), preview.isString,
                      runtime.context.exception == nil else { throw Failure.runtime }
                if prompt.isEmpty {
                    return Classification(tags: [], inputTokens: 0, outputTokens: 0, truncated: false,
                                          invalidOutput: false, cleaned: cleaned.toBool(), skipped: true)
                }

                // Only the identical system instruction and role wrapper can be reused. begin(pos)
                // discards all KV rows from pos onward. A failed or interrupted pass invalidates reuse.
                let count = Int(plan.forProperty("prefixCount")?.toInt32() ?? 0)
                let reuse = count > 0 && count < prompt.count && prefix.count == count && prompt.starts(with: prefix)
                prefix = []
                let ids = try infer(runtime, prompt: prompt, start: reuse ? count : 0, index: 1, total: 1,
                                    cleaned: cleaned.toBool(), truncated: truncated.toBool(),
                                    preview: preview.toString() ?? "", activity: activity, progress: { _, _, _ in })
                try Task.checkCancellation()
                guard let result = plan.invokeMethod("complete", withArguments: [ids]),
                      let tags = result.forProperty("tags")?.toArray() as? [String],
                      let valid = result.forProperty("valid"), valid.isBoolean,
                      runtime.context.exception == nil else { throw Failure.runtime }
                if count > 0, count < prompt.count { prefix = Array(prompt.prefix(count)) }
                let accepted = valid.toBool() && tags.count <= 1 &&
                    tags.allSatisfy(labels.contains)
                return Classification(tags: accepted ? tags : [], inputTokens: prompt.count, outputTokens: ids.count,
                                      truncated: truncated.toBool(), invalidOutput: !accepted,
                                      cleaned: cleaned.toBool(), skipped: false)
            }
        }
    }

    /// The kernel borrows an aligned, private copy of the GGUF tensor payload. Release it last,
    /// including when inspection, loading or tensor registration fails partway through.
    private final class Runtime {
        let context: JSContext
        let plan: JSValue
        let capacity: Int
        let limit: Int
        let payload: UnsafeMutableRawPointer
        let kernel: OpaquePointer

        init(context: JSContext, plan: JSValue, capacity: Int32, limit: Int32, length: Int) throws {
            guard let bytes = malloc(length) else { throw Failure.runtime }
            guard let handle = bm_narrative_create(bytes, length, 151936, capacity) else {
                free(bytes)
                throw Failure.runtime
            }
            self.context = context
            self.plan = plan
            self.capacity = Int(capacity)
            self.limit = Int(limit)
            self.payload = bytes
            self.kernel = handle
        }

        deinit {
            bm_narrative_destroy(kernel)
            free(payload)
        }
    }

    private static func load(
        file: URL, method: String, input: Any, progress: @Sendable (String, Int, Int) -> Void
    ) throws -> Runtime {
        guard file.isFileURL, file.host == nil || file.host == "" || file.host == "localhost" else { throw Failure.file }
        let scoped = file.startAccessingSecurityScopedResource()
        defer { if scoped { file.stopAccessingSecurityScopedResource() } }
        do {
            return try LocalScanner.withoutCloudDownloads {
                try autoreleasepool { try readModel(file: file, method: method, input: input, progress: progress) }
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch let failure as Failure {
            throw failure
        } catch {
            throw Failure.file
        }
    }

    private static func readModel(
        file: URL, method: String, input: Any, progress: @Sendable (String, Int, Int) -> Void
    ) throws -> Runtime {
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

        let headerSize = 12 * 1024 * 1024
        guard let header = context.evaluateScript("new Uint8Array(NarrativeModel.headerBytes)") else {
            throw Failure.runtime
        }
        try withBytes(header, minimum: headerSize) { destination in
            try readFile(fd, from: 0, length: headerSize, into: destination)
        }
        try Task.checkCancellation()
        guard let plan = api.invokeMethod(method, withArguments: [header, size, input]),
              context.exception == nil, !plan.isUndefined else { throw classify(context) }
        guard let start = plan.forProperty("start")?.toInt32(), start > 0, start <= headerSize,
              let tensors = plan.forProperty("tensors")?.toArray() as? [[String: Int]],
              let capacity = plan.forProperty("context")?.toInt32(),
              let limit = plan.forProperty("maxOutput")?.toInt32(), limit > 0, limit < capacity
        else { throw Failure.format }

        // A private copy stays valid if another process truncates the original file.
        let length = size - Int(start)
        let runtime = try Runtime(context: context, plan: plan, capacity: capacity, limit: limit, length: length)
        var cursor = 0
        while cursor < length {
            try Task.checkCancellation()
            let count = min(8 * 1024 * 1024, length - cursor)
            try readFile(fd, from: Int(start) + cursor, length: count, into: runtime.payload + cursor)
            cursor += count
            progress("loading", Int(start) + cursor, size)
        }
        var after = stat()
        guard fstat(fd, &after) == 0, after.st_size == info.st_size, after.st_mtimespec.tv_sec == info.st_mtimespec.tv_sec,
              after.st_mtimespec.tv_nsec == info.st_mtimespec.tv_nsec else { throw Failure.file }
        try Task.checkCancellation()
        for tensor in tensors {
            guard let layer = tensor["block"], let slot = tensor["slot"], let type = tensor["type"],
                  let offset = tensor["offset"], offset >= 0, offset < length,
                  bm_narrative_tensor(runtime.kernel, Int32(layer), Int32(slot), UInt32(offset), Int32(type)) == 1
            else { throw Failure.format }
        }

        return runtime
    }

    private static func infer(
        _ runtime: Runtime, prompt: [Int], start: Int = 0, index: Int, total: Int,
        cleaned: Bool = false, truncated: Bool = false, preview: String = "",
        activity: (@Sendable (Activity) -> Void)?, progress: @Sendable (String, Int, Int) -> Void
    ) throws -> [Int] {
        // The C handle borrows the tensor allocation until the final kernel call.
        defer { withExtendedLifetime(runtime) {} }
        let kernel = runtime.kernel
        let plan = runtime.plan
        let limit = runtime.limit
        guard !prompt.isEmpty, prompt.count + limit <= runtime.capacity,
              prompt.allSatisfy({ (0..<151936).contains($0) }) else { throw Failure.runtime }
        try Task.checkCancellation()
        var position = start
        var ids: [Int] = []
        // The JavaScript and native backends share one label grammar. This is
        // active for classification only. Narrative generation stays unrestricted.
        func options() throws -> [Int]? {
            guard plan.hasProperty("allowedNext") else { return nil }
            guard let choices = plan.invokeMethod("allowedNext", withArguments: [ids])?.toArray() as? [Int],
                  choices.allSatisfy({ (0..<151643).contains($0) }), runtime.context.exception == nil
            else { throw Failure.runtime }
            return choices
        }
        var allowed = try options()
        // Inspect the IDs actually passed to the kernel, after evidence selection and truncation.
        let inputText = activity == nil ? "" : try decode(prompt, using: "decodePrompt", plan: plan)
        func emit(complete: Bool) throws {
            guard let activity else { return }
            let response = try decode(ids, using: "decode", plan: plan)
            activity(Activity(index: index, total: total, prompt: inputText,
                              inputTokens: prompt.count, response: response,
                              outputTokens: ids.count, isComplete: complete,
                              cleaned: cleaned, truncated: truncated, preview: preview))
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
            var next = bm_narrative_finish(kernel, select ? 1 : 0)
            guard next >= 0 else { throw Failure.runtime }
            if reading { progress("reading", position, prompt.count) }
            if !select { continue }
            if let choices = allowed {
                guard let logits = bm_narrative_logits(kernel),
                      let best = choices.max(by: { logits[$0] < logits[$1] })
                else { throw Failure.runtime }
                next = Int32(best)
            }
            if next >= 151643 { break }
            ids.append(Int(next))
            try emit(complete: false)
            progress("writing", ids.count, Int(limit))
            if allowed != nil {
                allowed = try options()
                if allowed?.isEmpty == true { break }
                continue
            }
            let suffix = ids.count > 1 ? [Int(next), ids[ids.count - 2]] : [Int(next)]
            guard let stop = plan.invokeMethod("stop", withArguments: suffix), runtime.context.exception == nil
            else { throw Failure.runtime }
            if stop.toBool() { break }
        }
        try Task.checkCancellation()
        try emit(complete: true)
        return ids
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
