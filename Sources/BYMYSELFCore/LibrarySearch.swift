import Foundation

public extension VaultContents {
    func searchRecords(_ query: String, sourceID: UUID? = nil) -> [InteractionRecord] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let matches = records.compactMap { record -> (record: InteractionRecord, inMessage: Bool)? in
            guard sourceID == nil || record.sourceID == sourceID else { return nil }
            let inMessage = !term.isEmpty && record.text.localizedStandardContains(term)
            let topics = topics(for: record)
            guard term.isEmpty || inMessage || record.relativePath.localizedStandardContains(term)
                || record.sourceName.localizedStandardContains(term)
                || record.role.localizedStandardContains(term)
                || topics?.contains(where: { $0.localizedStandardContains(term) }) == true
                || (topics?.isEmpty == true && "Unclassified".localizedStandardContains(term))
            else { return nil }
            return (record, inMessage)
        }
        return matches.sorted { lhs, rhs in
            if lhs.inMessage != rhs.inMessage { return lhs.inMessage }
            let left = lhs.record.timestamp ?? .distantPast
            let right = rhs.record.timestamp ?? .distantPast
            return left == right ? lhs.record.id < rhs.record.id : left > right
        }.map(\.record)
    }

    /// Keep the import order when opening the file that contains a search result.
    func conversation(containing record: InteractionRecord) -> [InteractionRecord] {
        records.filter {
            $0.sourceID == record.sourceID && $0.relativePath == record.relativePath
                && (!record.relativePath.isEmpty || $0.id == record.id)
        }
    }
}
