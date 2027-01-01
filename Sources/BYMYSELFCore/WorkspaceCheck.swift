import Foundation

/// A deliberately narrow report. No record strings, identifiers, search
/// terms, hashes, source names or model-generated text can be serialized.
public enum WorkspaceCheck {
    public struct Report: Sendable, Codable, Equatable {
        public let messages, conversations, sources, projects, assigned: Int
        public let withWorkspace, userMessages, veryLong, repeatedPrefix, wrappers: Int
        public let unfiled, senderMatches, unclassifiedMatches, unevaluated: Int
        public let userHistories, otherUserMessages: Int
        public let builtInEvents, qwenEvents, invalidResults, skippedResults, taggedMessages: Int
        public let dominantTagCount, blankTags, distinctLabels, pendingQwen, corrections: Int
        public let suggestions, proposedConversations, duplicateTitles, homeMilliseconds: Int
        public let reviewedProjects, changedProjects, simulatedProjectMessages: Int
        public let questions, answers, citations, invalidCitations, briefHighlights, timelineItems: Int
        public let handoffReady, totalMilliseconds: Int

        public var text: String {
            let rows = [
                "\(messages) interactions in \(conversations) conversations from \(sources) \(sources == 1 ? "source" : "sources")",
                "\(projects) projects · \(assigned) conversations linked · \(unfiled) unfiled · \(withWorkspace) with a folder hint",
                "\(suggestions) suggestions covering \(proposedConversations) conversations · \(duplicateTitles) repeated titles",
                "\(reviewedProjects) review points · \(changedProjects) with changes",
                "\(userMessages) user messages · \(veryLong) over 12 KiB · \(wrappers) review histories · \(repeatedPrefix) repeated long starts",
                "\(builtInEvents) built-in evaluations · \(qwenEvents) Qwen events · \(pendingQwen) remaining",
                "\(invalidResults) invalid results · \(skippedResults) skipped · \(blankTags) empty model topic lists",
                "Dataset filters · \(senderMatches) user · \(unclassifiedMatches) unclassified · \(unevaluated) not evaluated",
                "\(distinctLabels) model labels across \(taggedMessages) evaluated messages · most frequent on \(dominantTagCount) · \(corrections) manual corrections",
                "\(simulatedProjectMessages) messages in the test project · \(briefHighlights) highlights · \(timelineItems) timeline items",
                "\(answers) of \(questions) questions returned passages · \(citations) citations checked · \(invalidCitations) invalid",
                handoffReady > 0 ? "An uncopied draft was prepared from one excerpt." : "No excerpt selected for a draft.",
                "Home \(homeMilliseconds) ms · checks \(totalMilliseconds) ms",
            ]
            return rows.joined(separator: "\n")
        }
    }

    /// Work on value-type copies and never accept a Vault, URL, output
    /// destination, key, file grant, or passphrase. No writes or inference.
    public static func run(_ data: VaultContents) throws -> Report {
        let start = ProcessInfo.processInfo.systemUptime
        func elapsed() -> Int { Int((ProcessInfo.processInfo.systemUptime - start) * 1000) }
        let home = try Continuity.home(in: data)
        let homeMilliseconds = elapsed()
        var conversations = Set<String>(), linked = Set<String>(), workspace = Set<String>()
        let assignments = ProjectEvidence.effectiveProjectAssignments(in: data)
        var long = 0, wrappers = 0, user = 0, repeats = 0, pending = 0, blanks = 0, evaluated = 0
        var tags = [String:Int](), prefixes = Set<String>()
        for (index,r) in data.records.enumerated() {
            if index.isMultiple(of: 128) { try Task.checkCancellation() }
            let key = ProjectEvidence.conversationKey(for: r)
            conversations.insert(key)
            if r.projectHint?.isEmpty == false { workspace.insert(key) }
            if assignments[r.id]?.isEmpty == false { linked.insert(key) }
            if r.role == "user" { user += 1 }
            if r.text.utf8.count > 12_288 { long += 1 }
            if r.text.utf8.count >= 400, !prefixes.insert(String(r.text.prefix(320))).inserted { repeats += 1 }
            if LibraryQuery.isReviewHistory(r.text) { wrappers += 1 }
            if data.needsQwen(r) { pending += 1 }
            if let labels = data.recordTags?[r.id] {
                evaluated += 1
                if labels.isEmpty { blanks += 1 }
                for label in Set(labels) { tags[label,default:0] += 1 }
            }
        }
        let events = data.inferenceEvents ?? []
        let qwen = events.filter(\.isQwen).count
        let proposed = home.suggestions.flatMap(\.conversations)
        // A generated row number cannot make an otherwise generic title informative.
        let repeatTitles = proposed.count - Set(proposed.map {
            $0.title.replacingOccurrences(of: #" · \d+$"#, with: "", options: .regularExpression)
        }).count
        let senders = data.libraryMatches(LibraryQuery("role:user"))
        let role = senders.rows.count
        let unlabeled = data.searchResults(LibraryQuery("topic:Unclassified")).count
        let unseen = data.searchResults(LibraryQuery("", topic: .unevaluated)).count
        try Task.checkCancellation()
        let selected = home.projects.first { $0.messageCount > 0 }
        var copy = data, id = selected?.id
        if id == nil, let candidate = home.suggestions.first, let first = candidate.conversations.first {
            id = try Continuity.accept(candidate, keys:[first.key], name:"Local review " + UUID().uuidString, in:&copy)
        }
        if id == nil, let r = data.records.last(where: { record in
            let key = ProjectEvidence.conversationKey(for: record)
            return data.projectEvidenceOverrides?.values.contains(where: { $0[key] == false }) != true
        }) {
            let project = LocalProject(name:"Local review", description:"Test one conversation in memory")
            copy.projects = (copy.projects ?? []) + [project]
            if ProjectEvidence.setDecision(true,projectID:project.id,record:r,in:&copy) { id = project.id }
        }
        var invalid = 0, citations = 0, answers = 0, asked = 0, handoff = 0
        var messages = 0, highlights = 0, timeline = 0
        if let id, let project = copy.projects?.first(where: { $0.id == id }) {
            messages = ProjectEvidence.effectiveProjectAssignments(in: copy).values.filter { $0.contains(id) }.count
            let brief = try ProjectBrief.build(project:project,in:copy)
            highlights = brief.highlights.count
            timeline = brief.timeline.count
            for entry in brief.highlights + Array(brief.timeline.prefix(8)) {
                try Task.checkCancellation()
                if let source = entry.sources.first {
                    citations += 1
                    guard let passage = ProjectBrief.resolve(source,in:copy),
                          passage.record.text[passage.range].utf16.elementsEqual(source.quote.utf16)
                    else { invalid += 1; continue }
                }
            }
            try Continuity.review(projectID:id,nextStep:"Check the source.",in:&copy)
        }
        let tasks: [(UUID?,[String])] = [(nil,["Where did we leave off?","What did we decide?"]),
            (id,["Where did we leave off?","Why?","What was the previous plan?","What is still open?","Qu’avons-nous décidé ?"])]
        for (scope,prompts) in tasks {
            var context = [String]()
            for question in prompts {
                try Task.checkCancellation()
                let result = try Continuity.ask(question,projectID:scope,context:context,in:copy)
                context = result.context
                asked += 1
                if !result.claims.isEmpty { answers += 1 }
                for claim in result.claims {
                    for cite in claim.sources {
                        try Task.checkCancellation()
                        citations += 1
                        guard let passage = Continuity.resolve(cite,projectID:scope,in:copy),
                              passage.record.text[passage.range].utf16.elementsEqual(cite.quote.utf16)
                        else { invalid += 1; continue }
                        if handoff == 0 && !Continuity.handoff(projectName:"Local review",claims:[claim],nextStep:"").isEmpty {
                            handoff = 1
                        }
                    }
                }
            }
        }
        let reviewed = home.projects.filter { $0.reviewedAt != nil }
        return Report(messages:data.records.count, conversations:conversations.count, sources:data.sources.count,
            projects:home.projects.count, assigned:linked.count, withWorkspace:workspace.count, userMessages:user,
            veryLong:long, repeatedPrefix:repeats, wrappers:wrappers, unfiled:home.unfiledCount ?? 0,
            senderMatches:role, unclassifiedMatches:unlabeled, unevaluated:unseen,
            userHistories:senders.reviewCount, otherUserMessages:role-senders.reviewCount, builtInEvents:events.count-qwen,
            qwenEvents:qwen, invalidResults:events.filter { $0.invalidOutput == true }.count,
            skippedResults:events.filter { $0.skipped == true }.count, taggedMessages:evaluated,
            dominantTagCount:tags.values.max() ?? 0, blankTags:blanks, distinctLabels:tags.count, pendingQwen:pending, corrections:data.manualTopics?.count ?? 0,
            suggestions:home.suggestions.count, proposedConversations:Set(proposed.map(\.key)).count,
            duplicateTitles:repeatTitles, homeMilliseconds:homeMilliseconds,
            reviewedProjects:reviewed.count, changedProjects:reviewed.filter { $0.added+$0.changed+$0.removed>0 }.count,
            simulatedProjectMessages:messages, questions:asked, answers:answers, citations:citations, invalidCitations:invalid,
            briefHighlights:highlights, timelineItems:timeline, handoffReady:handoff, totalMilliseconds:elapsed())
    }
}

/// A distribution of the current, visible topics. Historical retries and
/// stale records have no effect. Keep these counts out of the review export.
public struct CurrentTopic: Identifiable, Sendable, Equatable {
    public let name: String
    public let count: Int
    public var id: String { name }
    public var query: String { name == "Not evaluated" ? "topic:unevaluated" : "topic:" + name }

    public static func counts(in data: VaultContents) -> [CurrentTopic] {
        let labels = LocalTagger.availableTags
        let allowed = Dictionary(uniqueKeysWithValues: labels.map { ($0.lowercased(), $0) })
        var totals: [String:Int] = [:]
        for record in data.records {
            guard let tags = data.topics(for: record) else {
                totals["Not evaluated",default:0] += 1
                continue
            }
            if tags.isEmpty { totals["Unclassified",default:0] += 1 }
            for name in Set(tags.compactMap({ allowed[$0.lowercased()] })) {
                totals[name,default:0] += 1
            }
        }
        return totals.map { CurrentTopic(name:$0.key,count:$0.value) }.sorted {
            $0.count == $1.count ? $0.name < $1.name : $0.count > $1.count
        }
    }
}
