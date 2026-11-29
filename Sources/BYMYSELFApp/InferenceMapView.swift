import AppKit
import BYMYSELFCore
import SwiftUI
import WebKit

enum InferenceMapAppearance {
    static let background = Color(red: 13 / 255, green: 20 / 255, blue: 14 / 255)
}

struct InferenceMapView: View {
    @ObservedObject var model: DatasetModel
    let records: [InteractionRecord]
    let tags: [String: [String]]
    let projects: [LocalProject]
    var isTagging = false
    var isPaused = false

    @State private var page = 0
    private static let template = try? InferenceMapDocument.template()

    private var lastPage: Int {
        max(0, (records.count - 1) / InferenceMapSnapshot.pageSize)
    }

    var body: some View {
        if let template = Self.template {
            VStack(spacing: 0) {
                if lastPage > 0 {
                    HStack(spacing: 12) {
                        Button("Previous map page") { page -= 1 }
                            .disabled(page == 0)
                        Text("Map page \(min(page, lastPage) + 1) of \(lastPage + 1)")
                            .monospacedDigit()
                        Button("Next map page") { page += 1 }
                            .disabled(page >= lastPage)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(8)
                    .environment(\.colorScheme, .dark)
                    .background(InferenceMapAppearance.background)
                }

                LocalInferenceWebView(
                    template: template,
                    model: model,
                    input: .init(records: records, tags: tags, projects: projects, isTagging: isTagging,
                                 page: min(page, lastPage), isPaused: isPaused, canEditProjectEvidence: !model.busy)
                )
            }
            .onChange(of: lastPage) { _, next in
                page = min(page, next)
            }
        } else {
            ContentUnavailableView("Data map unavailable", systemImage: "point.3.connected.trianglepath.dotted",
                                   description: Text("The local map template couldn’t be opened."))
        }
    }
}

private struct LocalInferenceWebView: NSViewRepresentable {
    private static let conversationHandler = "inferenceMapConversation"
    let template: String
    let model: DatasetModel
    let input: Input

    struct Input: Equatable {
        let records: [InteractionRecord]
        let tags: [String: [String]]
        let projects: [LocalProject]
        let isTagging: Bool
        let page: Int
        let isPaused: Bool
        let canEditProjectEvidence: Bool
    }

    private enum RequestKind: String {
        case conversation = "bymyself-inference-conversation-request"
        case project = "bymyself-inference-project-request"
        case projectConversation = "bymyself-inference-project-conversation-request"
        case projectEdit = "bymyself-inference-project-edit"
    }

    private struct ProjectRequest: Sendable {
        let requestID: String
        let page: Int
        let showingAll: Bool
        let query: String

        init?(_ body: [String: Any], requestID: String) {
            guard let page = body["page"] as? Int, page >= 0,
                  let mode = body["mode"] as? String, mode == "matched" || mode == "all",
                  let query = body["query"] as? String, query.utf16.count <= 120 else { return nil }
            self.requestID = requestID
            self.page = page
            showingAll = mode == "all"
            self.query = query
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.limitsNavigationsToAppBoundDomains = true
        configuration.userContentController.add(context.coordinator, name: Self.conversationHandler)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.underPageBackgroundColor = NSColor(InferenceMapAppearance.background)
        context.coordinator.model = model
        context.coordinator.webView = view
        view.navigationDelegate = context.coordinator
        view.loadHTMLString(template, baseURL: URL(string: "about:blank"))
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        let coordinator = context.coordinator
        guard coordinator.input != input else { return }
        coordinator.input = input
        coordinator.render(in: view)
    }

    static func dismantleNSView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.disconnect()
        view.configuration.userContentController.removeScriptMessageHandler(forName: conversationHandler)
        view.stopLoading()
        view.loadHTMLString("", baseURL: URL(string: "about:blank"))
        view.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        weak var model: DatasetModel?
        weak var webView: WKWebView?
        var input: Input?
        private var isLoaded = false
        private var projectRead: Task<Void, Never>?

        func disconnect() {
            projectRead?.cancel()
            model = nil
            webView = nil
            input = nil
            isLoaded = false
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction) async
            -> WKNavigationActionPolicy {
            guard navigationAction.targetFrame?.isMainFrame == true,
                  navigationAction.request.url?.absoluteString == "about:blank" else { return .cancel }
            return .allow
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            isLoaded = true
            render(in: webView)
        }

        func render(in view: WKWebView) {
            guard canDeliver(to: view), let input else { return }
            let snapshot = InferenceMapSnapshot(
                records: input.records, tags: input.tags, isTagging: input.isTagging, page: input.page,
                isPaused: input.isPaused, projects: input.projects, canEditProjectEvidence: input.canEditProjectEvidence
            )
            guard let encoded = try? JSONEncoder().encode(snapshot),
                  let object = try? JSONSerialization.jsonObject(with: encoded) else { return }
            view.callAsyncJavaScript(
                "window.renderInferenceMap(snapshot);", arguments: ["snapshot": object],
                in: nil, in: .page, completionHandler: nil
            )
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let input, let model, let contents = model.contents,
                  message.name == LocalInferenceWebView.conversationHandler,
                  message.frameInfo.isMainFrame, let view = message.webView,
                  canDeliver(to: view),
                  let request = message.body as? [String: Any],
                  let type = request["type"] as? String, let kind = RequestKind(rawValue: type),
                  let requestID = request["requestID"] as? String, !requestID.isEmpty, requestID.utf8.count <= 64 else {
                return
            }

            if kind == .conversation {
                guard let recordIndex = request["recordIndex"] as? Int,
                      let pageStart = request["pageStart"] as? Int,
                      let page = request["page"] as? Int else { return }
                let conversation = InferenceMapConversation(
                    records: input.records, mapPage: input.page, pageStart: pageStart, recordIndex: recordIndex,
                    page: page, requestID: requestID
                )
                sendConversation(conversation, requestID: requestID, to: view)
                return
            }

            guard let name = request["name"] as? String, name.utf16.count <= 55,
                  let project = contents.projects?.first(where: { $0.name == name }) else {
                if kind == .projectConversation {
                    sendConversation(nil, requestID: requestID, to: view)
                } else {
                    sendProjectError("This project is no longer available.", requestID: requestID, to: view)
                }
                return
            }

            if kind == .projectConversation {
                guard let recordIndex = request["recordIndex"] as? Int,
                      let page = request["page"] as? Int,
                      contents.records.indices.contains(recordIndex), input.records.indices.contains(recordIndex),
                      contents.records[recordIndex].id == input.records[recordIndex].id,
                      ProjectEvidence.conversationKey(for: contents.records[recordIndex]) ==
                        ProjectEvidence.conversationKey(for: input.records[recordIndex]) else {
                    sendConversation(nil, requestID: requestID, to: view)
                    return
                }
                let conversation = InferenceMapConversation(
                    records: contents.records, absoluteRecordIndex: recordIndex, page: page, requestID: requestID
                )
                sendConversation(conversation, requestID: requestID, to: view)
                return
            }

            guard let projectRequest = ProjectRequest(request, requestID: requestID) else {
                sendProjectError("This project request could not be opened.", requestID: requestID, to: view)
                return
            }

            if kind == .project {
                sendProject(projectRequest, projectID: project.id, to: view)
                return
            }

            guard let recordIndex = request["recordIndex"] as? Int, input.records.indices.contains(recordIndex),
                  let action = request["action"] as? String else {
                sendProjectError("This conversation is no longer available.", requestID: requestID, to: view)
                return
            }
            let decision: Bool?
            switch action {
            case "include": decision = true
            case "exclude": decision = false
            case "automatic": decision = nil
            default:
                sendProjectError("This evidence action is unavailable.", requestID: requestID, to: view)
                return
            }
            model.setProjectEvidence(decision, projectID: project.id, recordIndex: recordIndex,
                                     record: input.records[recordIndex]) { [weak self, weak view] error in
                guard let self, let view, self.canDeliver(to: view) else { return }
                self.sendProject(projectRequest, projectID: project.id, error: error, to: view)
            }
        }

        private func canDeliver(to view: WKWebView) -> Bool {
            isLoaded && view === webView && view.url?.absoluteString == "about:blank" && model?.contents != nil
        }

        private func sendConversation(_ conversation: InferenceMapConversation?, requestID: String, to view: WKWebView) {
            let object: Any
            if let conversation, let encoded = try? JSONEncoder().encode(conversation),
               let value = try? JSONSerialization.jsonObject(with: encoded) {
                object = value
            } else {
                object = ["requestID": requestID, "error": "This record or page is no longer available."]
            }
            view.callAsyncJavaScript(
                "window.renderInferenceConversation(conversation);", arguments: ["conversation": object],
                in: nil, in: .page, completionHandler: nil
            )
        }

        private func sendProject(
            _ request: ProjectRequest, projectID: UUID, error: String? = nil, to view: WKWebView
        ) {
            guard let model, let contents = model.contents,
                  let project = contents.projects?.first(where: { $0.id == projectID }) else {
                sendProjectError("This project is no longer available.", requestID: request.requestID, to: view)
                return
            }
            projectRead?.cancel()
            let working = model.localInferenceWorkingProjects
            let worker = Task.detached(priority: .userInitiated) {
                ProjectEvidence.snapshot(project: project, in: contents, page: request.page,
                                         showingAll: request.showingAll, query: request.query,
                                         inferredAssignments: working)
            }
            projectRead = Task { [weak self, weak view] in
                let snapshot = await withTaskCancellationHandler {
                    await worker.value
                } onCancel: {
                    worker.cancel()
                }
                guard !Task.isCancelled, let self, let view, self.canDeliver(to: view) else { return }
                guard let encoded = try? JSONEncoder().encode(snapshot),
                      var object = (try? JSONSerialization.jsonObject(with: encoded)) as? [String: Any] else {
                    self.sendProjectError("This project could not be opened.", requestID: request.requestID, to: view)
                    return
                }
                object["requestID"] = request.requestID
                object["canEdit"] = self.model?.busy == false
                object["error"] = error
                self.sendProjectPayload(object, to: view)
            }
        }

        private func sendProjectError(_ error: String, requestID: String, to view: WKWebView) {
            sendProjectPayload(["requestID": requestID, "canEdit": false, "error": error], to: view)
        }

        private func sendProjectPayload(_ payload: [String: Any], to view: WKWebView) {
            view.callAsyncJavaScript(
                "window.renderInferenceProject(project);", arguments: ["project": payload],
                in: nil, in: .page, completionHandler: nil
            )
        }
    }
}
