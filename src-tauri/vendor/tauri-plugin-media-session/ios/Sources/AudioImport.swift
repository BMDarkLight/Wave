import Tauri
import UIKit
import UniformTypeIdentifiers

private struct PickOptions: Decodable {
    let multiple: Bool
    let folder: Bool
    let extensions: [String]
}

// Keep security-scoped access only for the duration of the copy. The library
// indexes the app-owned files, which remain accessible after a restart.
extension MediaSessionPlugin: UIDocumentPickerDelegate {
    @objc public func pickAudio(_ invoke: Invoke) throws {
        let options = try invoke.parseArgs(PickOptions.self)
        DispatchQueue.main.async {
            guard self.pendingImport == nil, let host = self.manager.viewController,
                  host.presentedViewController == nil else {
                invoke.reject("Close the current dialog before importing music.")
                return
            }
            let types = options.extensions.compactMap { UTType(filenameExtension: $0) }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: options.folder ? [.folder] : types + [.audio])
            picker.allowsMultipleSelection = options.multiple && !options.folder
            picker.delegate = self
            self.pendingImport = invoke
            host.present(picker, animated: true)
        }
    }

    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        pendingImport?.resolve(["paths": [String]()])
        pendingImport = nil
    }

    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let invoke = pendingImport else { return }
        pendingImport = nil
        DispatchQueue.global(qos: .userInitiated).async {
            let fs = FileManager.default
            let documents = fs.urls(for: .documentDirectory, in: .userDomainMask)[0]
            let batch = documents.appendingPathComponent("Imports/\(UUID().uuidString)")
            do {
                let options = try invoke.parseArgs(PickOptions.self)
                let allowed = Set(options.extensions + ["lrc"])
                var paths = [String]()
                for (index, url) in urls.enumerated() {
                    let scoped = url.startAccessingSecurityScopedResource()
                    defer { if scoped { url.stopAccessingSecurityScopedResource() } }
                    if url.standardizedFileURL.path.hasPrefix(documents.path + "/") {
                        paths.append(url.path)
                        continue
                    }
                    let dest = batch.appendingPathComponent("\(index)/\(url.lastPathComponent)")
                    var err: NSError?
                    var copyError: Error?
                    NSFileCoordinator().coordinate(readingItemAt: url, options: [], error: &err) { source in
                        do {
                            if options.folder {
                                let keys: Set<URLResourceKey> = [.isRegularFileKey, .isSymbolicLinkKey]
                                guard let files = fs.enumerator(at: source, includingPropertiesForKeys: Array(keys), options: [.skipsHiddenFiles, .skipsPackageDescendants]) else { throw CocoaError(.fileReadNoPermission) }
                                for case let file as URL in files where allowed.contains(file.pathExtension.lowercased()) {
                                    let attrs = try file.resourceValues(forKeys: keys)
                                    guard attrs.isRegularFile == true, attrs.isSymbolicLink != true else { continue }
                                    let target = dest.appendingPathComponent(file.pathComponents.dropFirst(source.pathComponents.count).joined(separator: "/"))
                                    try fs.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                                    try fs.copyItem(at: file, to: target)
                                }
                                guard fs.fileExists(atPath: dest.path) else { throw CocoaError(.fileReadUnsupportedScheme) }
                            } else {
                                guard options.extensions.contains(url.pathExtension.lowercased()) else { throw CocoaError(.fileReadUnknown) }
                                try fs.createDirectory(at: dest.deletingLastPathComponent(), withIntermediateDirectories: true)
                                try fs.copyItem(at: source, to: dest)
                            }
                        } catch { copyError = error }
                    }
                    if let error = copyError ?? err { throw error }
                    paths.append(dest.path)
                }
                invoke.resolve(["paths": paths])
            } catch {
                try? fs.removeItem(at: batch)
                invoke.reject("Could not import music. " + error.localizedDescription)
            }
        }
    }
}
