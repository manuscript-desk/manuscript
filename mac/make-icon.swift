import AppKit

// usage: swift make-icon.swift <icon.svg> <quick-look.png> <AppIcon.iconset>
// Quick Look draws the SVG's text right but on a white square, and NSImage draws its shape right but not its text,
// so the icon takes its colours from the first and its outline from the second.
let arguments = CommandLine.arguments
guard arguments.count == 4,
      let shape = NSImage(contentsOf: URL(filePath: arguments[1])),
      let colours = NSImage(contentsOf: URL(filePath: arguments[2])) else {
    FileHandle.standardError.write(Data("usage: swift make-icon.swift <icon.svg> <quick-look.png> <AppIcon.iconset>\n".utf8))
    exit(2)
}
let iconset = URL(filePath: arguments[3], directoryHint: .isDirectory)

func bitmap(_ pixels: Int, draw: () -> Void) -> NSBitmapImageRep {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    NSGraphicsContext.current?.imageInterpolation = .high
    draw()
    NSGraphicsContext.restoreGraphicsState()
    return rep
}

// Apple's grid puts an 824-point body on a 1024-point canvas.
let body = NSRect(x: 100, y: 100, width: 824, height: 824)
let master = NSImage(size: NSSize(width: 1024, height: 1024))
master.addRepresentation(bitmap(1024) {
    colours.draw(in: body)
    shape.draw(in: body, from: .zero, operation: .destinationIn, fraction: 1)
})

try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let rep = bitmap(size * scale) { master.draw(in: NSRect(x: 0, y: 0, width: size * scale, height: size * scale)) }
        let name = scale == 1 ? "icon_\(size)x\(size).png" : "icon_\(size)x\(size)@2x.png"
        try rep.representation(using: .png, properties: [:])!.write(to: iconset.appending(path: name))
    }
}
