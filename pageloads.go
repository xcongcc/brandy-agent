package main

// pageLoads counts the documents a brandy window commits. The first is the
// page the window opened with; every later one is a reload of the whole
// page (View → Reload, the error screen's Reload window, a full reload of
// the dev server), which starts with none of the old page's sessions, so
// closeAll stops them. Navigations inside the page (history.pushState, a
// fragment) commit no document on any platform and are not counted; mygo
// keeps the page's calls and channels across them too.
//
// committed runs on the main thread, in the navigation's commit, which
// comes before any call of the new page: mygo cancels the old page's calls
// there first, so a Start the old page left running cannot register a
// session after closeAll, and closeAll detaches synchronously, so a Start
// of the new page for the same file waits for the old writer to exit.
type pageLoads struct {
	n        int
	closeAll func()
}

func (p *pageLoads) committed() {
	p.n++
	if p.n > 1 {
		p.closeAll()
	}
}
