// Napodobený živý obraz skeneru (phoneView z test/vse.js Výkazu vozů): výřez kolem čísla, číslo ~69 % šířky,
// poměr 1056 × 1920, zmenšený do 1056 × 1920. Použití: swift obraz.swift <složka sady> <výstup> <předpona>
import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

let a = CommandLine.arguments
let src = URL(fileURLWithPath: a[1]), out = URL(fileURLWithPath: a[2]), prefix = a[3]
let samples = try JSONSerialization.jsonObject(with: Data(contentsOf: src.appendingPathComponent("samples.json"))) as! [[String: Any]]
for s in samples {
    let name = s["img"] as! String
    let b = (s["box"] as! [NSNumber]).map { $0.doubleValue }
    guard let isrc = CGImageSourceCreateWithURL(src.appendingPathComponent(name) as CFURL, nil),
          let img = CGImageSourceCreateImageAtIndex(isrc, 0, nil) else { print("nelze", name); continue }
    let W = Double(img.width), H = Double(img.height)
    var fw = (b[2] - b[0]) / 0.69
    var fh = fw * 1920 / 1056
    let fx = max(0, (b[0] + b[2]) / 2 - fw / 2)
    let fy = max(0, (b[1] + b[3]) / 2 - fh / 2)
    fw = min(fw, W - fx); fh = min(fh, H - fy)
    let k = min(1056 / fw, 1920 / fh)
    let ow = Int((fw * k).rounded()), oh = Int((fh * k).rounded())
    let ctx = CGContext(data: nil, width: ow, height: oh, bitsPerComponent: 8, bytesPerRow: 0,
                        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.interpolationQuality = .high
    // celý snímek zmenšený o k a posunutý tak, aby výřez (fx, fy, fw, fh) vyplnil plátno; osa y v CG zdola
    ctx.draw(img, in: CGRect(x: -fx * k, y: Double(oh) - (H - fy) * k + 0, width: W * k, height: H * k))
    let dst = CGImageDestinationCreateWithURL(out.appendingPathComponent("\(prefix)__obraz__\(name)") as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dst, ctx.makeImage()!, [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
    CGImageDestinationFinalize(dst)
}
print("hotovo", prefix, samples.count)
