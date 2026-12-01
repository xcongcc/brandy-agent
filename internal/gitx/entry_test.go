package gitx

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

// TestOnlyRunGoStartsGit fails when non-test code outside internal/gitx/run.go
// starts git directly, bypassing the trust gate and the hardening flags. It
// flags exec.Command, exec.CommandContext, and exec.LookPath whose program is
// git (a string literal or a string constant naming git, git.exe, or a path
// ending in either), an exec.Cmd literal whose Path is git, and any use of
// those functions other than a direct call, such as `e := exec.Command`.
func TestOnlyRunGoStartsGit(t *testing.T) {
	root := moduleRoot(t)
	allowed := filepath.Join(root, "internal", "gitx", "run.go")
	fset := token.NewFileSet()
	packages := map[string][]*ast.File{}
	names := map[*ast.File]string{}
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			name := d.Name()
			if path != root && (strings.HasPrefix(name, ".") || name == "node_modules" || name == "testdata") {
				return filepath.SkipDir
			}
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") || path == allowed {
			return nil
		}
		file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
		if err != nil {
			return err
		}
		dir := filepath.Dir(path)
		packages[dir] = append(packages[dir], file)
		names[file] = path
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(names) == 0 {
		t.Fatal("no Go files checked")
	}
	for _, files := range packages {
		consts := stringConsts(files)
		for _, file := range files {
			for _, problem := range gitStarts(file, consts) {
				t.Errorf("%s: %s outside internal/gitx/run.go", fset.Position(problem.pos), problem.what)
			}
		}
	}
}

type startProblem struct {
	pos  token.Pos
	what string
}

var execFuncs = map[string]int{"Command": 0, "LookPath": 0, "CommandContext": 1}

// gitStarts reports the direct git starts in file. consts holds the string
// constants of the file's package, local ones included; shadowing is ignored,
// which can only report more.
func gitStarts(file *ast.File, consts map[string]string) []startProblem {
	execName := ""
	for _, imp := range file.Imports {
		if p, _ := strconv.Unquote(imp.Path.Value); p == "os/exec" {
			execName = "exec"
			if imp.Name != nil {
				execName = imp.Name.Name
			}
		}
	}
	if execName == "" {
		return nil
	}
	var out []startProblem
	if execName == "." {
		return []startProblem{{file.Package, "a dot import of os/exec"}}
	}
	isExec := func(e ast.Expr, names ...string) (string, bool) {
		sel, ok := e.(*ast.SelectorExpr)
		if !ok {
			return "", false
		}
		pkg, ok := sel.X.(*ast.Ident)
		if !ok || pkg.Name != execName {
			return "", false
		}
		for _, n := range names {
			if sel.Sel.Name == n {
				return n, true
			}
		}
		return "", false
	}
	called := map[ast.Expr]bool{}
	ast.Inspect(file, func(n ast.Node) bool {
		switch n := n.(type) {
		case *ast.CallExpr:
			name, ok := isExec(n.Fun, "Command", "CommandContext", "LookPath")
			if !ok {
				return true
			}
			called[n.Fun] = true
			if i := execFuncs[name]; len(n.Args) > i {
				if v, ok := stringValue(n.Args[i], consts); ok && namesGit(v) {
					out = append(out, startProblem{n.Pos(), "exec." + name + "(" + strconv.Quote(v) + ")"})
				}
			}
		case *ast.CompositeLit:
			if _, ok := isExec(n.Type, "Cmd"); !ok {
				return true
			}
			for _, elt := range n.Elts {
				kv, ok := elt.(*ast.KeyValueExpr)
				if !ok {
					continue
				}
				if key, ok := kv.Key.(*ast.Ident); !ok || key.Name != "Path" {
					continue
				}
				if v, ok := stringValue(kv.Value, consts); ok && namesGit(v) {
					out = append(out, startProblem{n.Pos(), "exec.Cmd{Path: " + strconv.Quote(v) + "}"})
				}
			}
		}
		return true
	})
	ast.Inspect(file, func(n ast.Node) bool {
		sel, ok := n.(*ast.SelectorExpr)
		if !ok || called[sel] {
			return true
		}
		if name, ok := isExec(sel, "Command", "CommandContext", "LookPath"); ok {
			out = append(out, startProblem{sel.Pos(), "exec." + name + " used other than in a direct call"})
		}
		return true
	})
	return out
}

// stringConsts collects every string constant declared in files, at package
// level or inside functions, whose value stringValue can compute.
func stringConsts(files []*ast.File) map[string]string {
	consts := map[string]string{}
	var specs []*ast.ValueSpec
	for _, file := range files {
		ast.Inspect(file, func(n ast.Node) bool {
			if d, ok := n.(*ast.GenDecl); ok && d.Tok == token.CONST {
				for _, s := range d.Specs {
					specs = append(specs, s.(*ast.ValueSpec))
				}
			}
			return true
		})
	}
	// Constants can refer to each other in any order; repeat until stable.
	for changed := true; changed; {
		changed = false
		for _, spec := range specs {
			for i, name := range spec.Names {
				if i >= len(spec.Values) {
					continue
				}
				if _, done := consts[name.Name]; done {
					continue
				}
				if v, ok := stringValue(spec.Values[i], consts); ok {
					consts[name.Name] = v
					changed = true
				}
			}
		}
	}
	return consts
}

// stringValue evaluates a string literal, a known constant, or their
// concatenation.
func stringValue(e ast.Expr, consts map[string]string) (string, bool) {
	switch e := e.(type) {
	case *ast.BasicLit:
		if e.Kind != token.STRING {
			return "", false
		}
		v, err := strconv.Unquote(e.Value)
		return v, err == nil
	case *ast.Ident:
		v, ok := consts[e.Name]
		return v, ok
	case *ast.ParenExpr:
		return stringValue(e.X, consts)
	case *ast.BinaryExpr:
		if e.Op != token.ADD {
			return "", false
		}
		x, ok := stringValue(e.X, consts)
		if !ok {
			return "", false
		}
		y, ok := stringValue(e.Y, consts)
		return x + y, ok
	}
	return "", false
}

// namesGit reports a program name or path whose last element is git or
// git.exe.
func namesGit(v string) bool {
	base := v[strings.LastIndexAny(v, `/\`)+1:]
	return strings.EqualFold(base, "git") || strings.EqualFold(base, "git.exe")
}

func moduleRoot(t *testing.T) string {
	t.Helper()
	dir, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			t.Fatal("go.mod not found")
		}
		dir = parent
	}
}
