import Foundation

enum EvaluationResult {
    static func valid(_ v: JSONValue, op: String) -> Bool {
        func text(_ k: String, _ max: Int, nullable: Bool = false) -> Bool {
            if nullable, case .null = v[k] { return true }
            return v[k]?.length.map { $0 <= max } == true
        }
        func bools(_ ks: String...) -> Bool { ks.allSatisfy { v[$0]?.boolean != nil } }
        func one(_ k: String, _ options: [String]) -> Bool { v[k]?.string.map(options.contains) == true }
        func refs(_ k: String, _ count: Int, link: Bool = false) -> Bool {
            guard let a = v[k]?.items, a.count <= count else { return false }
            return a.allSatisfy { r in
                r.keys(link ? ["ref","label","host"] : ["ref","label"]) && r["ref"]?.string.map(SignerContract.ref) == true &&
                    r["label"]?.length.map { $0 <= 80 } == true && (!link || r["host"]?.length.map { $0 <= 253 } == true)
            }
        }
        switch op {
        case "printCheck":
            guard v.keys(["credentialField","signInForm","signedIn","formHosts"]), bools("credentialField","signInForm","signedIn"),
                  let a = v["formHosts"]?.items, a.count <= 50 else { return false }
            return a.allSatisfy { $0.length.map { $0 <= 253 } == true }
        case "pdfLink": return v.keys(["pdf","title"]) && text("pdf",2048,nullable: true) && text("title",120)
        case "settle": return v.keys(["settled"]) && v["settled"]?.boolean == true
        default: break
        }
        if v["kind"]?.string == "sign-in" { return v.keys(["kind","reason"]) && one("reason",["credential","host","form","frame"]) }
        if op == "view" {
            if v["kind"]?.string == "own-account" { return v.keys(["kind"]) }
            return v["kind"]?.string == "view" && v.keys(["kind","host","path","title","text","textTotal","textCut","main","links","buttons","searchFields","stopped"]) &&
                text("host",253) && text("path",8192) && text("title",160) && text("text",2400) &&
                (v["textTotal"]?.int ?? -1) >= 0 && bools("textCut","main","stopped") &&
                refs("links",60,link: true) && refs("buttons",20) && refs("searchFields",6)
        }
        let submits = ["none","search","other"]
        switch v["kind"]?.string {
        case "changed","stale","missing","gone": return v.keys(["kind"])
        case "clicked": return op == "click" && v.keys(["kind","blocked","stopped"]) && bools("blocked","stopped")
        case "typed": return op == "type" && v.keys(["kind","submitted","stopped"]) && bools("submitted","stopped")
        case "button": return op == "inspect" && v.keys(["kind","submit","newTab"]) && one("submit",submits) && bools("newTab")
        case "search": return op == "inspect" && v.keys(["kind","search","form","enter","newTab"]) && bools("search","form","enter","newTab")
        case "link":
            return op == "inspect" && v.keys(["kind","href","changed","download","newTab","submit"]) &&
                text("href",16384,nullable: true) && bools("changed","download","newTab") && one("submit",submits)
        case "refused":
            return v.keys(["kind"],["href","changed","download","newTab","submit","reason"]) &&
                (v["href"] == nil || text("href",16384,nullable: true)) &&
                ["changed","download","newTab"].allSatisfy { v[$0] == nil || v[$0]?.boolean != nil } &&
                (v["submit"] == nil || one("submit",submits)) &&
                (v["reason"] == nil || one("reason",["not-search","form","changed","tab","sign-out"]))
        default: return false
        }
    }
}
