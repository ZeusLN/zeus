import Foundation
import Lndmobile

// https://stackoverflow.com/a/32306142
extension StringProtocol {
  func index<S: StringProtocol>(of string: S, options: String.CompareOptions = []) -> Index? {
    range(of: string, options: options)?.lowerBound
  }
  func endIndex<S: StringProtocol>(of string: S, options: String.CompareOptions = []) -> Index? {
    range(of: string, options: options)?.upperBound
  }
  func indices<S: StringProtocol>(of string: S, options: String.CompareOptions = []) -> [Index] {
    ranges(of: string, options: options).map(\.lowerBound)
  }
  func ranges<S: StringProtocol>(of string: S, options: String.CompareOptions = []) -> [Range<Index>] {
    var result: [Range<Index>] = []
    var startIndex = self.startIndex
    while startIndex < endIndex,
        let range = self[startIndex...]
          .range(of: string, options: options) {
          result.append(range)
          startIndex = range.lowerBound < range.upperBound ? range.upperBound :
            index(range.lowerBound, offsetBy: 1, limitedBy: endIndex) ?? endIndex
    }
    return result
  }
}

@objc(LndMobile)
class LndMobile: RCTEventEmitter {
  @objc
  override static func moduleName() -> String! {
    "LndMobile"
  }

  override func supportedEvents() -> [String]! {
//    return Lnd.streamMethods.map{ $0.key }
    let mergedKeys = Array(Lnd.streamMethods.keys) + Array(Lnd.biStreamMethods.keys)
    return mergedKeys
  }

  @objc
  override static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc(initialize:rejecter:)
  func initialize(resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    // If regtest, we need to ask for LAN access permission
    // before lnd requests it, otherwise it won't have time and crash
    // https://developer.apple.com/forums/thread/663768

    // TODO handle chain param here
    // let chain = Bundle.main.object(forInfoDictionaryKey: "CHAIN") as? String
    // if (chain == "regtest") {
    //   NSLog("Triggering LAN access permission dialog")
    //   triggerLocalNetworkPrivacyAlert()
    // }
    resolve([
      "data": ""
    ])
  }

  func triggerLocalNetworkPrivacyAlert() {
    let sock4 = socket(AF_INET, SOCK_DGRAM, 0)
    guard sock4 >= 0 else { return }
    defer { close(sock4) }
    let sock6 = socket(AF_INET6, SOCK_DGRAM, 0)
    guard sock6 >= 0 else { return }
    defer { close(sock6) }

    let addresses = addressesOfDiscardServiceOnBroadcastCapableInterfaces()
    var message = [UInt8]("!".utf8)
    for address in addresses {
      address.withUnsafeBytes { buf in
        let sa = buf.baseAddress!.assumingMemoryBound(to: sockaddr.self)
        let saLen = socklen_t(buf.count)
        let sock = sa.pointee.sa_family == AF_INET ? sock4 : sock6
        _ = sendto(sock, &message, message.count, MSG_DONTWAIT, sa, saLen)
      }
    }
  }

  /// Returns the addresses of the discard service (port 9) on every
  /// broadcast-capable interface.
  ///
  /// Each array entry is contains either a `sockaddr_in` or `sockaddr_in6`.
  private func addressesOfDiscardServiceOnBroadcastCapableInterfaces() -> [Data] {
    var addrList: UnsafeMutablePointer<ifaddrs>? = nil
    let err = getifaddrs(&addrList)
    guard err == 0, let start = addrList else { return [] }
    defer { freeifaddrs(start) }
    return sequence(first: start, next: { $0.pointee.ifa_next })
      .compactMap { i -> Data? in
        guard
            (i.pointee.ifa_flags & UInt32(bitPattern: IFF_BROADCAST)) != 0,
            let sa = i.pointee.ifa_addr
        else { return nil }
        var result = Data(UnsafeRawBufferPointer(start: sa, count: Int(sa.pointee.sa_len)))
        switch CInt(sa.pointee.sa_family) {
        case AF_INET:
            result.withUnsafeMutableBytes { buf in
                let sin = buf.baseAddress!.assumingMemoryBound(to: sockaddr_in.self)
                sin.pointee.sin_port = UInt16(9).bigEndian
            }
        case AF_INET6:
            result.withUnsafeMutableBytes { buf in
                let sin6 = buf.baseAddress!.assumingMemoryBound(to: sockaddr_in6.self)
                sin6.pointee.sin6_port = UInt16(9).bigEndian
            }
        default:
            return nil
        }
        return result
      }
  }

  // lnd's gRPC errors read "rpc error: code = <Code> desc = <description>".
  // The description may span lines, hence dotMatchesLineSeparators.
  private static let grpcError = try? NSRegularExpression(
    pattern: "code = (\\S+) desc = (.*)",
    options: [.dotMatchesLineSeparators]
  )

  // Split a gRPC error into its code and description. Messages that don't
  // follow that format keep the whole text as the description instead of
  // trapping on an invalid range.
  static func grpcErrorCodeAndDesc(_ fullError: String) -> (String, String) {
    let range = NSRange(fullError.startIndex..., in: fullError)
    guard
      let match = grpcError?.firstMatch(in: fullError, options: [], range: range),
      let codeRange = Range(match.range(at: 1), in: fullError),
      let descRange = Range(match.range(at: 2), in: fullError)
    else {
      return ("Error", fullError)
    }
    return (String(fullError[codeRange]), String(fullError[descRange]))
  }

  @objc(checkStatus:rejecter:)
  func checkStatus(resolve: RCTPromiseResolveBlock, rejecter reject: RCTPromiseRejectBlock) {
    resolve(Lnd.shared.checkStatus())
  }

  @objc(startLnd:lndDir:isTorEnabled:isTestnet:resolver:rejecter:)
  func startLnd(_ args: String, lndDir: String, isTorEnabled: Bool, isTestnet: Bool, resolve: @escaping RCTPromiseResolveBlock, rejecter reject:@escaping RCTPromiseRejectBlock) {
    Lnd.shared.startLnd(args, lndDir: lndDir, isTorEnabled: isTorEnabled, isTestnet: isTestnet) { (data, error) in
      if let e = error {
        reject("error", e.localizedDescription, e)
        return
      }
      resolve([
        "data": data?.base64EncodedString()
      ])
    }
  }

  @objc(stopLnd:rejecter:)
  func stopLnd(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject:@escaping RCTPromiseRejectBlock) {
    Lnd.shared.stopLnd() { (data, error) in
      if let e = error {
        reject("error", e.localizedDescription, e)
        return
      }
      resolve([
        "data": data?.base64EncodedString()
      ])
    }
  }

  @objc(initWallet:password:recoveryWindow:channelsBackupBase64:resolver:rejecter:)
  func initWallet(_ seed: [AnyHashable], password: String, recoveryWindow: Int, channelsBackupBase64: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    Lnd.shared.initWallet(
      seed as! [String],
      password: password,
      recoveryWindow: Int32(recoveryWindow),
      channelsBackupsBase64: channelsBackupBase64
    ) { (data, error) in
      if let e = error {
        reject("error", e.localizedDescription, e)
        return
      }
      resolve([
        "data": data?.base64EncodedString()
      ])
    }
  }

  @objc(unlockWallet:resolver:rejecter:)
  func unlockWallet(_ password: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    Lnd.shared.unlockWallet(password) { (data, error) in
      if let e = error {
        reject("error", e.localizedDescription, e)
        return
      }
      resolve([
        "data": data?.base64EncodedString()
      ])
    }
  }

  @objc(sendCommand:payload:resolver:rejecter:)
  func sendCommand(_ method: String, payload: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    Lnd.shared.sendCommand(
      method,
      payload: payload
    ) { (data, error) in
      if let e = error {
        reject("error", e.localizedDescription, e)
        return
      }
      resolve([
        "data": data?.base64EncodedString()
      ])
    }
  }

  // Every stream of a method emits under the method name, so the caller's
  // request id is echoed in the body for JS to tell concurrent streams apart.
  // Shared subscriptions pass an empty id and get no field.
  func streamEventBody(_ body: [String: Any?], requestId: String) -> [String: Any?] {
    if requestId.isEmpty {
      return body
    }
    var tagged = body
    tagged["request_id"] = requestId
    return tagged
  }

  @objc(sendStreamCommand:payload:streamOnlyOnce:requestId:resolver:rejecter:)
  func sendStreamCommand(_ method: String, payload: String, streamOnlyOnce: Bool, requestId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    Lnd.shared.sendStreamCommand(
      method,
      payload: payload,
      streamOnlyOnce: streamOnlyOnce
    ) { (data, error) in
      if let e = error {
        NSLog("%@", "Stream error for " + method)
        NSLog("%@", e.localizedDescription)

        let (errorCode, errorDesc) = LndMobile.grpcErrorCodeAndDesc(e.localizedDescription)

        self.sendEvent(
          withName: method,
          body: self.streamEventBody(["error_code": errorCode, "error_desc": errorDesc], requestId: requestId)
        )
      } else {
        self.sendEvent(
          withName: method,
          body: self.streamEventBody(["data": data?.base64EncodedString()], requestId: requestId)
        )
      }
    }
    resolve("done")
  }

  @objc(sendBidiStreamCommand:streamOnlyOnce:requestId:resolver:rejecter:)
  func sendBidiStreamCommand(_ method: String, streamOnlyOnce: Bool, requestId: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    Lnd.shared.sendBidiStreamCommand(
      method,
      streamOnlyOnce: streamOnlyOnce
    ) { (data, error) in
      if let e = error {
        NSLog("%@", "Stream error for " + method)
        NSLog("%@", e.localizedDescription)

        let (errorCode, errorDesc) = LndMobile.grpcErrorCodeAndDesc(e.localizedDescription)

        self.sendEvent(
          withName: method,
          body: self.streamEventBody(["error_code": errorCode, "error_desc": errorDesc], requestId: requestId)
        )
      } else {
        self.sendEvent(
          withName: method,
          body: self.streamEventBody(["data": data?.base64EncodedString()], requestId: requestId)
        )
      }
    }
    resolve("done")
  }

  @objc(writeToStream:payload:resolver:rejecter:)
  func writeToStream(_ method: String, payload: String, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    Lnd.shared.writeToStream(
      method,
      payload: payload
    ) { (data, error) in
      if let e = error {
        NSLog("%@", "writeToStream error for " + method)
        NSLog("%@", e.localizedDescription)
        reject("error", e.localizedDescription, e)
      } else {
        resolve(data)
      }
    }
  }

@objc(gossipSync:lndDir:isSqlite:resolver:rejecter:)
  func gossipSync(serviceUrl: String, lndDir: String, isSqlite: Bool, resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
   let applicationSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
   let folderName = lndDir.isEmpty ? "lnd" : lndDir
   let lndPath = applicationSupport.appendingPathComponent(folderName, isDirectory: true)
   let cachePath = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]

    Lnd.shared.gossipSync(serviceUrl, cacheDir: cachePath.path, dataDir: lndPath.path, isSqlite: isSqlite, callback: { (data, error) in
     if let e = error {
       reject("error", e.localizedDescription, e)
       return
     }
     resolve([
       "data": data
     ])
   })
 }

  @objc(cancelGossipSync:rejecter:)
  func cancelGossipSync(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject:@escaping RCTPromiseRejectBlock) {
    Lnd.shared.cancelGossipSync() { (data, error) in
      if let e = error {
        reject("error", e.localizedDescription, e)
        return
      }
      resolve([
        "data": data?.base64EncodedString()
      ])
    }
  }
}
