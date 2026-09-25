import Foundation
import XCTest

final class NpmVitestTests: XCTestCase {
  private func findProjectRoot(startingAt path: String) -> URL? {
    var current = URL(fileURLWithPath: path, isDirectory: true)

    while true {
      if FileManager.default.fileExists(atPath: current.appendingPathComponent("package.json").path) {
        return current
      }

      let parent = current.deletingLastPathComponent()
      if parent.path == current.path {
        return nil
      }
      current = parent
    }
  }

  private func runNpmTest(in directory: URL) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
    process.arguments = ["npm", "test"]
    process.currentDirectoryURL = directory

    let outPipe = Pipe()
    process.standardOutput = outPipe
    process.standardError = outPipe

    try process.run()
    process.waitUntilExit()

    let data = outPipe.fileHandleForReading.readDataToEndOfFile()
    if let output = String(data: data, encoding: .utf8), !output.isEmpty {
      print(output)
    }

    return process.terminationStatus
  }

  func testVitestSuitePasses() throws {
    let environment = ProcessInfo.processInfo.environment
    let startPath = environment["COMPLYTRAIL_PROJECT_ROOT"] ?? FileManager.default.currentDirectoryPath
    guard let root = findProjectRoot(startingAt: startPath) else {
      XCTFail("Could not locate package.json from path: \(startPath)")
      return
    }

    XCTAssertEqual(try runNpmTest(in: root), 0)
  }
}
