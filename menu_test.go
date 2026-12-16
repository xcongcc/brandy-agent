package main

import (
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/egoist/mygo"
)

var menuGOOS = []string{"darwin", "linux", "windows"}

// walkMenus visits the English and Chinese specs side by side.
func walkMenus(t *testing.T, path string, en, zh []*mygo.MenuItem, stub *mygo.MenuItem, visit func(path string, en, zh *mygo.MenuItem)) {
	t.Helper()
	if len(en) != len(zh) {
		t.Fatalf("%s: %d English items, %d Chinese", path, len(en), len(zh))
	}
	for i := range en {
		p := path + "/" + strconv.Itoa(i)
		if en[i] == stub || zh[i] == stub {
			if en[i] != zh[i] {
				t.Errorf("%s: update item in one language only", p)
			}
			continue
		}
		visit(p, en[i], zh[i])
		walkMenus(t, p, en[i].Submenu, zh[i].Submenu, stub, visit)
	}
}

// brandyLabelled reports whether the item's label is brandy's own.
func brandyLabelled(it *mygo.MenuItem) bool {
	return it.Role == "" && it.Type != mygo.MenuItemSeparator
}

func TestMenuLabelsTranslated(t *testing.T) {
	for _, goos := range menuGOOS {
		t.Run(goos, func(t *testing.T) {
			stub := &mygo.MenuItem{Label: "Check for Updates…"}
			en := menuItems("en", goos, stub)
			zh := menuItems("zh", goos, stub)
			walkMenus(t, goos, en, zh, stub, func(p string, e, z *mygo.MenuItem) {
				if e.Role != z.Role || e.Type != z.Type || e.Accelerator != z.Accelerator || e.Hidden != z.Hidden {
					t.Errorf("%s: %q and %q differ beyond the label", p, e.Label, z.Label)
				}
				if (e.Click == nil) != (z.Click == nil) {
					t.Errorf("%s: %q has Click in one language only", p, e.Label)
				}
				if (e.Submenu == nil) != (z.Submenu == nil) {
					t.Errorf("%s: %q has a submenu in one language only", p, e.Label)
				}
				if !brandyLabelled(e) {
					return
				}
				want, ok := menuZh[e.Label]
				if !ok {
					t.Errorf("%s: %q has no entry in menuZh", p, e.Label)
					return
				}
				if z.Label != want || want == "" || want == e.Label {
					t.Errorf("%s: %q in Chinese is %q, want a translation %q", p, e.Label, z.Label, want)
				}
			})
			help, helpZh := en[len(en)-1], zh[len(zh)-1]
			if goos == "darwin" {
				if help.Role != mygo.RoleHelp || help.Label != "" || helpZh.Label != "" {
					t.Errorf("darwin Help: role %q label %q/%q, want RoleHelp with mygo's label", help.Role, help.Label, helpZh.Label)
				}
			} else if help.Role != "" || help.Label != "Help" || helpZh.Label != "帮助" {
				t.Errorf("%s Help: role %q label %q/%q, want a plain Help/帮助", goos, help.Role, help.Label, helpZh.Label)
			}
		})
	}
}

func TestMenuCatalogueHasNoUnusedEntry(t *testing.T) {
	used := map[string]bool{}
	var collect func([]*mygo.MenuItem)
	stub := &mygo.MenuItem{}
	collect = func(items []*mygo.MenuItem) {
		for _, it := range items {
			if it == stub {
				continue
			}
			if brandyLabelled(it) {
				used[it.Label] = true
			}
			collect(it.Submenu)
		}
	}
	for _, goos := range menuGOOS {
		collect(menuItems("en", goos, stub))
	}
	for en := range menuZh {
		if !used[en] {
			t.Errorf("menuZh has %q, which no menu uses", en)
		}
	}
	for en := range used {
		if _, ok := menuZh[en]; !ok {
			t.Errorf("menu label %q has no entry in menuZh", en)
		}
	}
}

func TestMenuAccelerators(t *testing.T) {
	want := map[string]string{
		"New Chat":            "CmdOrCtrl+N",
		"Open Project…":       "CmdOrCtrl+O",
		"Close Session":       "CmdOrCtrl+W",
		"Settings…":           "CmdOrCtrl+,",
		"Command Palette…":    "CmdOrCtrl+K",
		"Toggle Sidebar":      "CmdOrCtrl+B",
		"Toggle Changes":      "CmdOrCtrl+Shift+G",
		"Find in Chat…":       "CmdOrCtrl+F",
		"Previous Reply":      "CmdOrCtrl+[",
		"Next Reply":          "CmdOrCtrl+]",
		"Stop Run":            "",
		"Compact Context":     "CmdOrCtrl+Shift+C",
		"Compact with Focus…": "",
		"Slim Context…":       "",
		"Session Tree…":       "CmdOrCtrl+Shift+T",
		"Model & Thinking…":   "CmdOrCtrl+Shift+M",
		"Rename Session…":     "",
		"Export as HTML…":     "",
		"Reveal Session File": "",
		"Pi Documentation":    "",
		"Mygo Documentation":  "",
	}
	for _, goos := range menuGOOS {
		got := map[string]string{}
		var collect func([]*mygo.MenuItem)
		collect = func(items []*mygo.MenuItem) {
			for _, it := range items {
				if brandyLabelled(it) && it.Submenu == nil {
					got[it.Label] = it.Accelerator
				}
				if it.Role != "" && it.Accelerator != "" {
					t.Errorf("%s: role %q has its own accelerator %q", goos, it.Role, it.Accelerator)
				}
				collect(it.Submenu)
			}
		}
		collect(menuItems("en", goos, &mygo.MenuItem{Role: mygo.RoleAbout}))
		if len(got) != len(want) {
			t.Errorf("%s: %d command items, want %d: %v", goos, len(got), len(want), got)
		}
		for label, accel := range want {
			if a, ok := got[label]; !ok || a != accel {
				t.Errorf("%s: %q accelerator %q (present %v), want %q", goos, label, a, ok, accel)
			}
		}
	}
}

// pageEntry matches a single-line `key: "value",` entry, with the key quoted
// or bare.
var pageEntry = regexp.MustCompile(`^\s*(?:"((?:[^"\\]|\\.)*)"|([A-Za-z_$][\w$]*))\s*:\s*"((?:[^"\\]|\\.)*)",?\s*$`)

// pageZh reads the `zh = { … }` object of the page's catalogue. Keys that
// appear more than once map to every value seen.
func pageZh(t *testing.T) map[string][]string {
	t.Helper()
	src, err := os.ReadFile("frontend/src/lib/i18n.ts")
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(src), "\n")
	start := -1
	for i, line := range lines {
		if strings.HasPrefix(line, "export const zh = {") {
			start = i + 1
			break
		}
	}
	if start < 0 {
		t.Fatal("frontend/src/lib/i18n.ts: no `export const zh = {` object")
	}
	out := map[string][]string{}
	for _, line := range lines[start:] {
		if strings.HasPrefix(line, "}") {
			return out
		}
		m := pageEntry.FindStringSubmatch(line)
		if m == nil {
			continue
		}
		key := m[2]
		if key == "" {
			key, _ = strconv.Unquote(`"` + m[1] + `"`)
		}
		value, _ := strconv.Unquote(`"` + m[3] + `"`)
		out[key] = append(out[key], value)
	}
	t.Fatal("frontend/src/lib/i18n.ts: the zh object does not end")
	return nil
}

func TestMenuMatchesPageWording(t *testing.T) {
	pageKeys := map[string]string{
		"File":                "File",
		"New Chat":            "New chat",
		"Open Project…":       "Open project…",
		"Close Session":       "Close session",
		"Settings…":           "Settings",
		"View":                "View",
		"Command Palette…":    "Command palette",
		"Toggle Sidebar":      "Toggle sidebar",
		"Toggle Changes":      "Toggle changes panel",
		"Session":             "Session",
		"Find in Chat…":       "Find in chat…",
		"Previous Reply":      "Previous reply",
		"Next Reply":          "Next reply",
		"Stop Run":            "Stop run",
		"Compact Context":     "Compact context",
		"Compact with Focus…": "Compact with focus…",
		"Slim Context…":       "Slim context…",
		"Session Tree…":       "Session tree…",
		"Model & Thinking…":   "Model & thinking…",
		"Rename Session…":     "Rename session…",
		"Export as HTML…":     "Export as HTML…",
		"Reveal Session File": "Reveal session file",
		"Help":                "Help",
	}
	page := pageZh(t)
	labels := make([]string, 0, len(pageKeys))
	for label := range pageKeys {
		labels = append(labels, label)
	}
	sort.Strings(labels)
	for _, label := range labels {
		key := pageKeys[label]
		values := page[key]
		if len(values) != 1 {
			t.Errorf("i18n.ts zh has %d entries for %q (menu %q), want exactly 1", len(values), key, label)
			continue
		}
		want := values[0]
		if strings.HasSuffix(label, "…") && !strings.HasSuffix(key, "…") {
			want += "…"
		}
		if menuZh[label] != want {
			t.Errorf("menu %q is %q in Chinese; the page's %q is %q", label, menuZh[label], key, want)
		}
	}
}
