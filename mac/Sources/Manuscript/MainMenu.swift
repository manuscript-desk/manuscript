import AppKit

@MainActor
func makeMainMenu() -> NSMenu {
    let main = NSMenu()

    let app = submenu(of: main, "Manuscript")
    app.addItem(item("About Manuscript", #selector(NSApplication.orderFrontStandardAboutPanel(_:))))
    app.addItem(item("Restart Server", #selector(AppDelegate.restartServer(_:))))
    app.addItem(.separator())
    app.addItem(item("Hide Manuscript", #selector(NSApplication.hide(_:)), "h"))
    app.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
    app.addItem(item("Show All", #selector(NSApplication.unhideAllApplications(_:))))
    app.addItem(.separator())
    app.addItem(item("Quit Manuscript", #selector(NSApplication.terminate(_:)), "q"))

    let file = submenu(of: main, "File")
    file.addItem(item("Print…", #selector(AppWebView.printPage(_:)), "p"))

    let edit = submenu(of: main, "Edit")
    edit.addItem(item("Undo", Selector(("undo:")), "z"))
    edit.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
    edit.addItem(.separator())
    edit.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
    edit.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
    edit.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
    edit.addItem(item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]))
    edit.addItem(item("Delete", #selector(NSText.delete(_:))))
    edit.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))

    edit.addItem(.separator())
    let find = submenu(of: edit, "Find")
    find.addItem(item("Find…", #selector(AppWebView.showFind(_:)), "f"))
    find.addItem(item("Find Next", #selector(AppWebView.findNext(_:)), "g"))
    find.addItem(item("Find Previous", #selector(AppWebView.findPrevious(_:)), "g", [.command, .shift]))
    find.addItem(item("Use Selection for Find", #selector(AppWebView.useSelectionForFind(_:)), "e"))

    let view = submenu(of: main, "View")
    view.addItem(item("Reload", #selector(WKWebViewActions.reload(_:)), "r"))
    view.addItem(item("Force Reload", #selector(AppWebView.forceReload(_:)), "r", [.command, .shift]))
    view.addItem(.separator())
    view.addItem(item("Actual Size", #selector(AppWebView.actualSize(_:)), "0"))
    view.addItem(item("Zoom In", #selector(AppWebView.zoomIn(_:)), "+"))
    let zoomInEquals = item("Zoom In", #selector(AppWebView.zoomIn(_:)), "=")
    zoomInEquals.isHidden = true
    zoomInEquals.allowsKeyEquivalentWhenHidden = true
    view.addItem(zoomInEquals)
    view.addItem(item("Zoom Out", #selector(AppWebView.zoomOut(_:)), "-"))
    view.addItem(.separator())
    view.addItem(item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]))

    let history = submenu(of: main, "History")
    history.addItem(item("Back", #selector(WKWebViewActions.goBack(_:))))
    history.addItem(item("Forward", #selector(WKWebViewActions.goForward(_:))))

    let window = submenu(of: main, "Window")
    window.addItem(item("Main Window", #selector(AppDelegate.showMainWindow(_:)), "1"))
    window.addItem(item("Show Server Log", #selector(AppDelegate.showServerLog(_:))))
    window.addItem(.separator())
    window.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
    window.addItem(item("Zoom", #selector(NSWindow.performZoom(_:))))
    window.addItem(.separator())
    window.addItem(item("Close", #selector(NSWindow.performClose(_:)), "w"))
    window.addItem(.separator())
    window.addItem(item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))))
    NSApp.windowsMenu = window

    return main
}

/// Names the WKWebView actions for `#selector`; the menu sends them down the responder chain.
@objc private protocol WKWebViewActions {
    func reload(_ sender: Any?)
    func goBack(_ sender: Any?)
    func goForward(_ sender: Any?)
}

@MainActor
private func submenu(of main: NSMenu, _ title: String) -> NSMenu {
    let menu = NSMenu(title: title)
    let holder = NSMenuItem(title: title, action: nil, keyEquivalent: "")
    holder.submenu = menu
    main.addItem(holder)
    return menu
}

@MainActor
private func item(_ title: String, _ action: Selector, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
    let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
    item.keyEquivalentModifierMask = modifiers
    return item
}
