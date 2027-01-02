import UIKit

@_cdecl("wave_open_url")
public func openWaveURL(_ string: UnsafePointer<CChar>) {
    guard let url = URL(string: String(cString: string)),
          ["https", "http"].contains(url.scheme?.lowercased() ?? "") else { return }
    DispatchQueue.main.async { UIApplication.shared.open(url) }
}
