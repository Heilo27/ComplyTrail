import Foundation

func latestNvmBinPath() -> String? {
  let nvmVersionsDir = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
    .appendingPathComponent(".nvm/versions/node", isDirectory: true)
  guard let versionDirs = try? FileManager.default.contentsOfDirectory(
    at: nvmVersionsDir,
    includingPropertiesForKeys: [.isDirectoryKey],
    options: [.skipsHiddenFiles]
  ) else {
    return nil
  }

  let sorted = versionDirs.sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedDescending }
  for versionDir in sorted {
    let binPath = versionDir.appendingPathComponent("bin", isDirectory: true).path
    if FileManager.default.isExecutableFile(atPath: "\(binPath)/npm") {
      return binPath
    }
  }
  return nil
}

func resolveNpmExecutable(with environment: [String: String]) -> String? {
  var searchPaths: [String] = []
  if let existingPath = environment["PATH"] {
    searchPaths.append(contentsOf: existingPath.split(separator: ":").map(String.init))
  }
  searchPaths.append(contentsOf: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"])
  if let nvmBin = latestNvmBinPath() {
    searchPaths.append(nvmBin)
  }

  var seen = Set<String>()
  for path in searchPaths where !path.isEmpty {
    if !seen.insert(path).inserted {
      continue
    }
    let candidate = "\(path)/npm"
    if FileManager.default.isExecutableFile(atPath: candidate) {
      return candidate
    }
  }
  return nil
}

func findProjectRoot(startingAt path: String) -> URL? {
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

@discardableResult
func runProcess(_ launchPath: String, _ arguments: [String], in directory: URL) -> Int32 {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: launchPath)
  process.arguments = arguments
  process.currentDirectoryURL = directory
  process.standardInput = FileHandle.standardInput
  process.standardOutput = FileHandle.standardOutput
  process.standardError = FileHandle.standardError

  do {
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
  } catch {
    fputs("error: Failed to run \(launchPath): \(error)\n", stderr)
    return 1
  }
}

let environment = ProcessInfo.processInfo.environment
let startPath = environment["COMPLYTRAIL_PROJECT_ROOT"] ?? FileManager.default.currentDirectoryPath
guard let projectRoot = findProjectRoot(startingAt: startPath) else {
  fputs("error: Could not locate package.json from path: \(startPath)\n", stderr)
  exit(1)
}
guard let npmExecutable = resolveNpmExecutable(with: environment) else {
  fputs("error: npm was not found. Install Node.js or add npm to PATH.\n", stderr)
  exit(1)
}

let mode = CommandLine.arguments.dropFirst().first ?? "build"
let npmArgs: [String]

switch mode {
case "build":
  npmArgs = ["run", "build"]
case "test":
  npmArgs = ["test"]
case "dev":
  npmArgs = ["run", "dev"]
default:
  print("Usage: ComplyTrail [build|test|dev]")
  exit(64)
}

exit(runProcess(npmExecutable, npmArgs, in: projectRoot))
