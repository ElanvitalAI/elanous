// CROWN-DECISION-CLI-OOB-CONFIRM — biometric owner check (no password fallback). Prints `touch-id:ok` and exits 0 only on success.
import Foundation
import LocalAuthentication

let reason = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "Elanous 대표 결정 확인"
let ctx = LAContext()
ctx.localizedFallbackTitle = ""
var err: NSError?
guard ctx.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: &err) else {
  FileHandle.standardError.write("touch-id:unavailable\n".data(using: .utf8)!)
  exit(2)
}
let done = DispatchSemaphore(value: 0)
var ok = false
ctx.evaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, localizedReason: reason) { success, _ in ok = success; done.signal() }
done.wait()
if ok { print("touch-id:ok"); exit(0) }
FileHandle.standardError.write("touch-id:denied\n".data(using: .utf8)!)
exit(1)
