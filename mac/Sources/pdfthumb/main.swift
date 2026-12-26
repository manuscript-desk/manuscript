import CoreGraphics
import Darwin
import Foundation
import ImageIO
import UniformTypeIdentifiers

let maxInputBytes = 16 * 1024 * 1024
// One second above the 12 s wall limit, because at an equal limit SIGXCPU beat the wall watchdog's exit 73 on a one-core render (measured 2026-12-02).
let cpuLimitSeconds: rlim_t = 13

setpriority(PRIO_PROCESS, 0, 10)
var cpuLimit = rlimit(rlim_cur: cpuLimitSeconds, rlim_max: cpuLimitSeconds)
setrlimit(RLIMIT_CPU, &cpuLimit)
var coreLimit = rlimit(rlim_cur: 0, rlim_max: 0)
setrlimit(RLIMIT_CORE, &coreLimit)

let args = CommandLine.arguments
guard args.count == 4,
      let maxPx = Int(args[1]), maxPx >= 1, maxPx <= 4096,
      let capMB = Int(args[2]), capMB >= 1,
      let wallS = Int(args[3]), wallS >= 1 else {
    _exit(10)
}

let capBytes = UInt64(capMB) * 1024 * 1024
let wallNs = UInt64(wallS) * 1_000_000_000
let startedNs = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW)

Thread.detachNewThread {
    let pid = getpid()
    while true {
        usleep(5_000)
        var info = rusage_info_v4()
        let rc = withUnsafeMutablePointer(to: &info) { ptr -> Int32 in
            ptr.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) {
                proc_pid_rusage(pid, RUSAGE_INFO_V4, $0)
            }
        }
        if rc != 0 || info.ri_phys_footprint > capBytes {
            _exit(72)
        }
        if clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) &- startedNs >= wallNs {
            _exit(73)
        }
    }
}

var input = Data()
var buffer = [UInt8](repeating: 0, count: 65_536)
while true {
    let count = buffer.withUnsafeMutableBytes { raw in
        Darwin.read(STDIN_FILENO, raw.baseAddress, raw.count)
    }
    if count > 0 {
        if input.count + count > maxInputBytes {
            _exit(11)
        }
        input.append(buffer, count: count)
    } else if count == 0 {
        break
    } else if errno == EINTR {
        continue
    } else {
        _exit(11)
    }
}

if input.isEmpty {
    _exit(11)
}

guard let provider = CGDataProvider(data: input as CFData),
      let document = CGPDFDocument(provider) else {
    _exit(11)
}

if document.isEncrypted {
    _exit(12)
}

guard let page = document.page(at: 1) else {
    _exit(13)
}

let box = page.getBoxRect(.cropBox)
guard box.origin.x.isFinite, box.origin.y.isFinite,
      box.width.isFinite, box.height.isFinite,
      box.width > 0, box.height > 0 else {
    _exit(14)
}

let rotation = ((page.rotationAngle % 360) + 360) % 360
let swapped = rotation == 90 || rotation == 270
let effectiveWidth = swapped ? box.height : box.width
let effectiveHeight = swapped ? box.width : box.height
let scale = CGFloat(maxPx) / max(effectiveWidth, effectiveHeight)
let outWidth = max(1, min(maxPx, Int((effectiveWidth * scale).rounded())))
let outHeight = max(1, min(maxPx, Int((effectiveHeight * scale).rounded())))

guard let colourSpace = CGColorSpace(name: CGColorSpace.sRGB),
      let context = CGContext(
        data: nil,
        width: outWidth,
        height: outHeight,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colourSpace,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
      ) else {
    _exit(15)
}

context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
context.fill(CGRect(x: 0, y: 0, width: outWidth, height: outHeight))
context.interpolationQuality = .high

context.scaleBy(x: CGFloat(outWidth) / effectiveWidth, y: CGFloat(outHeight) / effectiveHeight)
switch rotation {
case 90:
    context.translateBy(x: 0, y: box.width)
    context.rotate(by: -.pi / 2)
case 180:
    context.translateBy(x: box.width, y: box.height)
    context.rotate(by: .pi)
case 270:
    context.translateBy(x: box.height, y: 0)
    context.rotate(by: .pi / 2)
default:
    break
}
context.translateBy(x: -box.origin.x, y: -box.origin.y)
context.drawPDFPage(page)

guard let image = context.makeImage() else {
    _exit(16)
}

guard let encoded = CFDataCreateMutable(nil, 0),
      let destination = CGImageDestinationCreateWithData(encoded, UTType.png.identifier as CFString, 1, nil) else {
    _exit(17)
}
CGImageDestinationAddImage(destination, image, nil)
guard CGImageDestinationFinalize(destination) else {
    _exit(17)
}

let png = encoded as Data
let written = png.withUnsafeBytes { raw -> Bool in
    guard let base = raw.baseAddress else { return false }
    var offset = 0
    while offset < raw.count {
        let step = Darwin.write(STDOUT_FILENO, base.advanced(by: offset), raw.count - offset)
        if step > 0 {
            offset += step
        } else if step < 0 && errno == EINTR {
            continue
        } else {
            return false
        }
    }
    return true
}

_exit(written ? 0 : 17)
