import Darwin
import ManuscriptSignerCore

exit(Signer.run(arguments: Array(CommandLine.arguments.dropFirst()), policy: ProductionChromePolicy()))
