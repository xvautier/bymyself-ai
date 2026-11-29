import AppKit
import BYMYSELFCore
import SwiftUI

struct LocalInferenceTab: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents
    let start: () -> Void
    let showMap: () -> Void

    private var enabled: Bool { contents.localInferenceEnabled == true }
    private var tags: [String: [String]] { model.inferenceMapTags(in: contents) }
    private var hasNewRecords: Bool { model.hasPendingLocalInference(in: contents) }
    private var progress: LocalInferenceProgress? { model.localInferenceProgress }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 5) {
                    Text("Local Inference")
                        .font(.title2.weight(.semibold))
                    Text(progress?.phase == .paused ? "Paused" : progress != nil ? "Running" : enabled ? "Enabled" : "Disabled")
                        .foregroundStyle(.secondary)
                }
                Spacer()
                if enabled {
                    Button("Disable Local Inference", action: model.disableLocalInference)
                        .disabled(model.busy)
                    Button((contents.projects ?? []).isEmpty ? "Tag New Records" : "Tag & Match Records", action: start)
                        .disabled(model.busy || !hasNewRecords)
                }
                if enabled || progress != nil {
                    Button("Open Full-Screen Map", systemImage: "arrow.up.left.and.arrow.down.right", action: showMap)
                        .buttonStyle(.borderedProminent)
                }
            }
            .padding([.top, .horizontal], 18)
            Text("Local inference is built in. It works offline from the first run with no extra installs.")
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 18)
                .padding(.top, 8)
                .padding(.bottom, 14)
            Divider()

            if let progress {
                InferenceProgressBar(progress: progress, pause: model.pauseLocalInference,
                                     resume: model.resumeLocalInference, stop: model.stopLocalInference)
                Divider()
            }

            if enabled || progress != nil {
                InferenceMapView(model: model, records: contents.records, tags: tags, projects: contents.projects ?? [],
                                 isTagging: progress?.phase == .tagging || progress?.phase == .pausing,
                                 isPaused: progress?.phase == .paused)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                ContentUnavailableView {
                    Label("Tag your dataset on this Mac", systemImage: "tag")
                } description: {
                    Text("Local inference is off by default. Enable it to tag records and match them to your project descriptions on this Mac.")
                } actions: {
                    Button("Enable Local Inference", action: start)
                        .buttonStyle(.borderedProminent)
                        .disabled(model.busy)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            if let message = model.failure ?? model.status {
                Divider()
                Text(message)
                    .font(.callout)
                    .foregroundStyle(model.failure == nil ? Color.secondary : Color.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
            }
        }
    }
}

struct FullScreenInferenceMap: View {
    @ObservedObject var model: DatasetModel
    let contents: VaultContents
    let stop: () -> Void
    let close: () -> Void

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Label("Data Map", systemImage: "point.3.connected.trianglepath.dotted")
                    .font(.headline)
                Spacer()
                Button("Back to Local Inference", action: close)
            }
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
            Divider()
            if let progress = model.localInferenceProgress {
                InferenceProgressBar(progress: progress, pause: model.pauseLocalInference,
                                     resume: model.resumeLocalInference, stop: stop)
                Divider()
            }
            InferenceMapView(
                model: model,
                records: contents.records,
                tags: model.inferenceMapTags(in: contents),
                projects: contents.projects ?? [],
                isTagging: model.localInferenceProgress?.phase == .tagging || model.localInferenceProgress?.phase == .pausing,
                isPaused: model.localInferenceProgress?.phase == .paused
            )
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            if let message = model.failure ?? model.status {
                Divider()
                Text(message)
                    .font(.callout)
                    .foregroundStyle(model.failure == nil ? Color.secondary : Color.red)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(12)
            }
        }
        .environment(\.colorScheme, .dark)
        .background(InferenceMapAppearance.background)
    }
}

private struct InferenceProgressBar: View {
    let progress: LocalInferenceProgress
    let pause: () -> Void
    let resume: () -> Void
    let stop: () -> Void

    private var heading: String {
        switch progress.phase {
        case .tagging: "Tagging records"
        case .pausing: "Pausing tagging"
        case .paused: "Tagging paused"
        case .saving: "Saving tags"
        case .stopping: "Stopping tagging"
        }
    }

    var body: some View {
        HStack(spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(heading).font(.callout.weight(.semibold))
                if progress.total > 0 {
                    Text("\(progress.completed) of \(progress.total) records checked")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                }
            }
            if progress.total > 0 {
                ProgressView(value: Double(progress.completed), total: Double(progress.total))
                    .accessibilityLabel("Local tagging progress")
                    .frame(maxWidth: 180)
            } else if progress.phase != .paused {
                ProgressView().controlSize(.small)
            }
            Spacer()
            if progress.phase == .pausing || progress.phase == .paused {
                Button("Resume", systemImage: "play.fill", action: resume)
                    .help("Resume local tagging")
            } else {
                Button("Pause", systemImage: "pause.fill", action: pause)
                    .help("Pause local tagging and retain progress")
                    .disabled(progress.phase != .tagging)
            }
            Button("Stop", systemImage: "stop.fill", action: stop)
                .help("Discard unsaved tags from this run")
                .disabled(progress.phase != .tagging && progress.phase != .pausing && progress.phase != .paused)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 8)
    }
}
