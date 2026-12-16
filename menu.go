package main

import (
	"runtime"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/plugins/updater"

	"brandy-agent/internal/app"
)

// menuZh translates brandy's own menu labels, keyed by the English label as
// the page's t() is. Role items take their labels from mygo's catalog.
// menu_test.go fails on a missing or unused entry, and where the page shows
// the same command, on Chinese that differs from frontend/src/lib/i18n.ts.
var menuZh = map[string]string{
	"File":                "文件",
	"New Chat":            "新对话",
	"Open Project…":       "打开项目…",
	"Close Session":       "关闭会话",
	"Settings…":           "设置…",
	"View":                "视图",
	"Command Palette…":    "命令面板…",
	"Toggle Sidebar":      "显示/隐藏侧边栏",
	"Toggle Changes":      "显示/隐藏更改面板",
	"Session":             "会话",
	"Find in Chat…":       "在对话中查找…",
	"Previous Reply":      "上一条回复",
	"Next Reply":          "下一条回复",
	"Stop Run":            "停止运行",
	"Compact Context":     "压缩上下文",
	"Compact with Focus…": "带关注点压缩…",
	"Slim Context…":       "精简上下文…",
	"Session Tree…":       "会话树…",
	"Model & Thinking…":   "模型与思考…",
	"Rename Session…":     "重命名会话…",
	"Export as HTML…":     "导出为 HTML…",
	"Reveal Session File": "显示会话文件",
	"Help":                "帮助",
	"Pi Documentation":    "pi 文档",
	"Mygo Documentation":  "mygo 文档",
}

// menuLanguage maps the locale mygo shows to the menu's language, "en" or
// "zh", so brandy's labels always agree with mygo's role labels.
func menuLanguage(locale string) string {
	return app.SystemLanguage([]string{locale})
}

// buildMenu returns the menu bar in the language of the given mygo locale.
func buildMenu(locale string) *mygo.Menu {
	return mygo.NewMenu(menuItems(menuLanguage(locale), runtime.GOOS, updater.MenuItem()))
}

// menuItems is the menu bar's item spec in lang ("en" or "zh") for goos.
// The update item is passed in, so tests need neither the updater plugin
// nor a native menu. Each emit item is a page command in the table in
// frontend/src/app/commands.ts, which owns its id, label, and shortcut;
// commands.test.ts fails when an item's submenu, English label, or
// accelerator differs from the table. Keep each emit item on one line.
func menuItems(lang, goos string, update *mygo.MenuItem) []*mygo.MenuItem {
	tr := func(en string) string {
		if lang == "zh" {
			if zh, ok := menuZh[en]; ok {
				return zh
			}
		}
		return en
	}
	emit := func(command string) func(*mygo.MenuItem, *mygo.Window) {
		return func(_ *mygo.MenuItem, win *mygo.Window) {
			msg := app.MenuCommand{Command: command}
			if win == nil {
				_ = app.MenuCommandEvent.Broadcast(msg)
				return
			}
			_ = app.MenuCommandEvent.Emit(win, msg)
		}
	}
	help := []*mygo.MenuItem{
		update,
		mygo.Separator(),
		{Label: tr("Pi Documentation"), Click: func(*mygo.MenuItem, *mygo.Window) {
			_ = mygo.Shell.OpenExternal("https://pi.dev/docs/latest")
		}},
		{Label: tr("Mygo Documentation"), Click: func(*mygo.MenuItem, *mygo.Window) {
			_ = mygo.Shell.OpenExternal("https://mygo.run/docs")
		}},
	}
	// On macOS the Help role makes AppKit keep the search field whatever the
	// title's language; mygo labels it. RoleHelp is hidden elsewhere.
	helpMenu := &mygo.MenuItem{Label: tr("Help"), Submenu: help}
	if goos == "darwin" {
		helpMenu = &mygo.MenuItem{Role: mygo.RoleHelp, Submenu: help}
	}
	return []*mygo.MenuItem{
		{Role: mygo.RoleAppMenu},
		{Label: tr("File"), Submenu: []*mygo.MenuItem{
			{Label: tr("New Chat"), Accelerator: "CmdOrCtrl+N", Click: emit("newChat")},
			{Label: tr("Open Project…"), Accelerator: "CmdOrCtrl+O", Click: emit("openProject")},
			mygo.Separator(),
			{Label: tr("Close Session"), Accelerator: "CmdOrCtrl+W", Click: emit("closeSession")},
			mygo.Separator(),
			{Label: tr("Settings…"), Accelerator: "CmdOrCtrl+,", Click: emit("settings")},
			mygo.Separator(),
			{Role: mygo.RoleQuit},
		}},
		{Role: mygo.RoleEditMenu},
		{Label: tr("View"), Submenu: []*mygo.MenuItem{
			{Label: tr("Command Palette…"), Accelerator: "CmdOrCtrl+K", Click: emit("commandPalette")},
			mygo.Separator(),
			{Label: tr("Toggle Sidebar"), Accelerator: "CmdOrCtrl+B", Click: emit("toggleSidebar")},
			{Label: tr("Toggle Changes"), Accelerator: "CmdOrCtrl+Shift+G", Click: emit("toggleChanges")},
			mygo.Separator(),
			{Role: mygo.RoleReload},
			{Role: mygo.RoleToggleDevTools},
			mygo.Separator(),
			{Role: mygo.RoleResetZoom},
			{Role: mygo.RoleZoomIn},
			{Role: mygo.RoleZoomOut},
			mygo.Separator(),
			{Role: mygo.RoleToggleFullScreen},
		}},
		{Label: tr("Session"), Submenu: []*mygo.MenuItem{
			{Label: tr("Find in Chat…"), Accelerator: "CmdOrCtrl+F", Click: emit("find")},
			{Label: tr("Previous Reply"), Accelerator: "CmdOrCtrl+[", Click: emit("previousReply")},
			{Label: tr("Next Reply"), Accelerator: "CmdOrCtrl+]", Click: emit("nextReply")},
			mygo.Separator(),
			{Label: tr("Stop Run"), Click: emit("stop")},
			{Label: tr("Compact Context"), Accelerator: "CmdOrCtrl+Shift+C", Click: emit("compact")},
			{Label: tr("Compact with Focus…"), Click: emit("compactFocus")},
			{Label: tr("Slim Context…"), Click: emit("slimContext")},
			{Label: tr("Session Tree…"), Accelerator: "CmdOrCtrl+Shift+T", Click: emit("sessionTree")},
			{Label: tr("Model & Thinking…"), Accelerator: "CmdOrCtrl+Shift+M", Click: emit("modelPicker")},
			mygo.Separator(),
			{Label: tr("Rename Session…"), Click: emit("renameSession")},
			{Label: tr("Export as HTML…"), Click: emit("exportHtml")},
			{Label: tr("Reveal Session File"), Click: emit("revealSession")},
		}},
		{Role: mygo.RoleWindowMenu},
		helpMenu,
	}
}
