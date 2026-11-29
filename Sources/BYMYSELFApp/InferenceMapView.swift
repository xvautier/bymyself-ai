import AppKit
import BYMYSELFCore
import SwiftUI
import WebKit

struct InferenceMapView: View {
    let records: [InteractionRecord]
    let tags: [String: [String]]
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
                }

                LocalInferenceWebView(
                    template: template,
                    input: .init(records: records, tags: tags, isTagging: isTagging, page: min(page, lastPage),
                                 isPaused: isPaused)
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
    let input: Input

    struct Input: Equatable {
        let records: [InteractionRecord]
        let tags: [String: [String]]
        let isTagging: Bool
        let page: Int
        let isPaused: Bool
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.limitsNavigationsToAppBoundDomains = true
        configuration.userContentController.add(context.coordinator, name: Self.conversationHandler)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.underPageBackgroundColor = NSColor(red: 0.047, green: 0.078, blue: 0.102, alpha: 1)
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
        coordinator.input = nil
        view.configuration.userContentController.removeScriptMessageHandler(forName: conversationHandler)
        view.stopLoading()
        view.loadHTMLString("", baseURL: URL(string: "about:blank"))
        view.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        var input: Input?
        private var isLoaded = false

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
            guard isLoaded, let input else { return }
            let snapshot = InferenceMapSnapshot(
                records: input.records, tags: input.tags, isTagging: input.isTagging, page: input.page,
                isPaused: input.isPaused
            )
            guard let encoded = try? JSONEncoder().encode(snapshot),
                  let object = try? JSONSerialization.jsonObject(with: encoded) else { return }
            view.callAsyncJavaScript(
                "window.renderInferenceMap(snapshot);", arguments: ["snapshot": object],
                in: nil, in: .page, completionHandler: nil
            )
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard isLoaded, let input, message.name == LocalInferenceWebView.conversationHandler,
                  message.frameInfo.isMainFrame, let view = message.webView,
                  view.url?.absoluteString == "about:blank",
                  let request = message.body as? [String: Any],
                  request["type"] as? String == "bymyself-inference-conversation-request",
                  let requestID = request["requestID"] as? String, !requestID.isEmpty, requestID.utf8.count <= 64,
                  let recordIndex = request["recordIndex"] as? Int,
                  let pageStart = request["pageStart"] as? Int,
                  let page = request["page"] as? Int else { return }

            let conversation = InferenceMapConversation(
                records: input.records, mapPage: input.page, pageStart: pageStart, recordIndex: recordIndex,
                page: page, requestID: requestID
            )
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
    }
}
