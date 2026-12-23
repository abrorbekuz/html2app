// html2apk launcher: fetches Node, JDK 21 and the Android SDK once, then runs packager.js.
package main

import (
	"archive/tar"
	"archive/zip"
	"bufio"
	"compress/gzip"
	"crypto/sha1"
	"crypto/sha256"
	"embed"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"fmt"
	"hash"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

//go:embed packager.js release.js public
var app embed.FS

const win = runtime.GOOS == "windows"

func must(err error) {
	if err != nil {
		fmt.Println("\nSetup stopped:", err)
		if win {
			fmt.Println("Press Enter to close.")
			bufio.NewReader(os.Stdin).ReadString('\n')
		}
		os.Exit(1)
	}
}

func get(url string) io.ReadCloser {
	r, err := http.Get(url)
	must(err)
	if r.StatusCode != 200 {
		must(fmt.Errorf("%s returned %s", url, r.Status))
	}
	return r.Body
}

// download saves url to a temp file and verifies its checksum
func download(url, sum string, h hash.Hash) string {
	fmt.Println("Downloading", url)
	f, err := os.CreateTemp("", "html2apk-*")
	must(err)
	defer f.Close()
	body := get(url)
	defer body.Close()
	_, err = io.Copy(io.MultiWriter(f, h), body)
	must(err)
	if !strings.EqualFold(hex.EncodeToString(h.Sum(nil)), sum) {
		must(fmt.Errorf("checksum mismatch for %s", url))
	}
	return f.Name()
}

// target drops the archive's top folder and refuses paths that escape dir
func target(dir, name string) string {
	_, rest, _ := strings.Cut(name, "/")
	if rest == "" {
		return ""
	}
	if !filepath.IsLocal(rest) {
		must(fmt.Errorf("unsafe path in archive: %s", name))
	}
	return filepath.Join(dir, rest)
}

func save(path string, mode fs.FileMode, r io.Reader) {
	must(os.MkdirAll(filepath.Dir(path), 0o755))
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, mode.Perm()|0o200)
	must(err)
	defer f.Close()
	_, err = io.Copy(f, r)
	must(err)
}

func extract(file string, isZip bool, dir string) {
	if isZip {
		z, err := zip.OpenReader(file)
		must(err)
		defer z.Close()
		for _, e := range z.File {
			if p := target(dir, e.Name); p != "" && !e.FileInfo().IsDir() {
				r, err := e.Open()
				must(err)
				save(p, e.Mode(), r)
				r.Close()
			}
		}
		return
	}
	f, err := os.Open(file)
	must(err)
	defer f.Close()
	g, err := gzip.NewReader(f)
	must(err)
	t := tar.NewReader(g)
	for {
		h, err := t.Next()
		if err == io.EOF {
			return
		}
		must(err)
		p := target(dir, strings.TrimPrefix(h.Name, "./"))
		if p == "" {
			continue
		}
		switch h.Typeflag {
		case tar.TypeReg:
			save(p, h.FileInfo().Mode(), t)
		case tar.TypeSymlink:
			rel, err := filepath.Rel(dir, filepath.Join(filepath.Dir(p), h.Linkname))
			if err != nil || filepath.IsAbs(h.Linkname) || !filepath.IsLocal(rel) {
				must(fmt.Errorf("unsafe link: %s", h.Name))
			}
			must(os.MkdirAll(filepath.Dir(p), 0o755))
			must(os.Symlink(h.Linkname, p))
		}
	}
}

// install unpacks into a .part folder first, so an interrupted run is redone
func install(dir, url, sum string, h hash.Hash) {
	file := download(url, sum, h)
	defer os.Remove(file)
	part := dir + ".part"
	must(os.RemoveAll(part))
	extract(file, strings.HasSuffix(url, ".zip"), part)
	must(os.RemoveAll(dir))
	must(os.Rename(part, dir))
}

func exists(p string) bool { _, err := os.Stat(p); return err == nil }

func pick(windows, mac, linux string) string {
	switch runtime.GOOS {
	case "windows":
		return windows
	case "darwin":
		return mac
	}
	return linux
}

func arch() string {
	if runtime.GOARCH == "arm64" && !win {
		return "arm64"
	}
	return "x64"
}

func node(dir string) {
	base := "https://nodejs.org/dist/latest-v24.x/"
	body := get(base + "SHASUMS256.txt")
	defer body.Close()
	suffix := "-" + pick("win", "darwin", "linux") + "-" + arch() + pick(".zip", ".tar.gz", ".tar.gz")
	s := bufio.NewScanner(body)
	for s.Scan() {
		if f := strings.Fields(s.Text()); len(f) == 2 && strings.HasSuffix(f[1], suffix) {
			install(dir, base+f[1], f[0], sha256.New())
			return
		}
	}
	must(fmt.Errorf("no Node build found for this system"))
}

// systemNode returns the folder of an installed Node 22+ that has npm, or ""
func systemNode() string {
	p, err := exec.LookPath("node")
	if err != nil {
		return ""
	}
	if _, err := exec.LookPath("npm"); err != nil {
		return ""
	}
	out, err := exec.Command(p, "-p", "process.versions.node").Output()
	major, _ := strconv.Atoi(strings.Split(string(out), ".")[0])
	if err != nil || major < 22 {
		return ""
	}
	return filepath.Dir(p)
}

// systemJava returns an installed JDK 21-24 home, or ""
func systemJava() string {
	homes := []string{os.Getenv("JAVA_HOME")}
	if p, err := exec.LookPath("javac"); err == nil {
		if real, err := filepath.EvalSymlinks(p); err == nil {
			homes = append(homes, filepath.Dir(filepath.Dir(real)))
		}
	}
	others, _ := filepath.Glob("/usr/lib/jvm/*")
	homes = append(append(homes, others...), "/opt/android-studio/jbr",
		"/Applications/Android Studio.app/Contents/jbr/Contents/Home",
		`C:\Program Files\Android\Android Studio\jbr`)
	for _, h := range homes {
		if h == "" {
			continue
		}
		out, err := exec.Command(filepath.Join(h, "bin", pick("javac.exe", "javac", "javac")), "-version").Output()
		v, _, _ := strings.Cut(strings.TrimPrefix(strings.TrimSpace(string(out)), "javac "), ".")
		if major, _ := strconv.Atoi(v); err == nil && major >= 21 && major <= 24 {
			return h
		}
	}
	return ""
}

// systemSDK returns an installed Android SDK, or ""
func systemSDK() string {
	user, _ := os.UserHomeDir()
	for _, d := range []string{os.Getenv("ANDROID_HOME"), os.Getenv("ANDROID_SDK_ROOT"),
		filepath.Join(user, "Android/Sdk"), filepath.Join(user, "Library/Android/sdk"),
		filepath.Join(user, "AppData/Local/Android/Sdk"), "/opt/android-sdk"} {
		if d != "" && exists(filepath.Join(d, "platform-tools")) {
			return d
		}
	}
	return ""
}

func jdk(dir string) {
	body := get("https://api.adoptium.net/v3/assets/latest/21/hotspot?image_type=jdk&architecture=" +
		pick("x64", map[string]string{"x64": "x64", "arm64": "aarch64"}[arch()], "x64") + "&os=" + pick("windows", "mac", "linux"))
	defer body.Close()
	var r []struct {
		Binary struct {
			Package struct{ Link, Checksum string }
		}
	}
	must(json.NewDecoder(body).Decode(&r))
	if len(r) == 0 {
		must(fmt.Errorf("no JDK found for this system"))
	}
	install(dir, r[0].Binary.Package.Link, r[0].Binary.Package.Checksum, sha256.New())
}

func cmdlineTools(dir string) {
	repo := "https://dl.google.com/android/repository/"
	body := get(repo + "repository2-3.xml")
	defer body.Close()
	var x struct {
		Packages []struct {
			Path     string `xml:"path,attr"`
			Archives []struct {
				OS  string `xml:"host-os"`
				Sum string `xml:"complete>checksum"`
				URL string `xml:"complete>url"`
			} `xml:"archives>archive"`
		} `xml:"remotePackage"`
	}
	must(xml.NewDecoder(body).Decode(&x))
	for _, p := range x.Packages {
		for _, a := range p.Archives {
			if p.Path == "cmdline-tools;latest" && a.OS == pick("windows", "macosx", "linux") {
				install(dir, repo+a.URL, a.Sum, sha1.New())
				return
			}
		}
	}
	must(fmt.Errorf("Android command-line tools not found"))
}

func run(name string, args ...string) error {
	c := exec.Command(name, args...)
	c.Stdin, c.Stdout, c.Stderr = os.Stdin, os.Stdout, os.Stderr
	return c.Run()
}

func main() {
	if runtime.GOOS == "linux" && runtime.GOARCH != "amd64" {
		must(fmt.Errorf("ARM Linux is not supported yet"))
	}
	home := os.Getenv("HTML2APK_HOME")
	if home == "" {
		h, err := os.UserHomeDir()
		must(err)
		home = filepath.Join(h, ".html2apk")
	}
	tools := filepath.Join(home, "tools")
	must(os.MkdirAll(tools, 0o755))

	nodeDir := filepath.Join(tools, "node")
	nodeBin := systemNode()
	if nodeBin == "" {
		if !exists(nodeDir) {
			node(nodeDir)
		}
		nodeBin = filepath.Join(nodeDir, pick("", "bin", "bin"))
	}

	javaHome := systemJava()
	if javaHome == "" {
		jdkDir := filepath.Join(tools, "jdk")
		if !exists(jdkDir) {
			jdk(jdkDir)
		}
		javaHome = filepath.Join(jdkDir, pick("", "Contents/Home", ""))
	}

	sdk := systemSDK()
	own := sdk == ""
	if own {
		sdk = filepath.Join(tools, "sdk")
	}
	latest := filepath.Join(sdk, "cmdline-tools", "latest")
	if own && !exists(latest) {
		must(os.MkdirAll(filepath.Dir(latest), 0o755))
		cmdlineTools(latest)
	}

	os.Setenv("JAVA_HOME", javaHome)
	os.Setenv("ANDROID_HOME", sdk)
	os.Setenv("ANDROID_SDK_ROOT", sdk)
	os.Setenv("PATH", nodeBin+string(os.PathListSeparator)+filepath.Join(javaHome, "bin")+string(os.PathListSeparator)+os.Getenv("PATH"))

	if own && !exists(filepath.Join(sdk, "platform-tools")) {
		manager := filepath.Join(latest, "bin", pick("sdkmanager.bat", "sdkmanager", "sdkmanager"))
		fmt.Println("\nPlease read and accept the Android SDK licenses.")
		must(run(manager, "--sdk_root="+sdk, "--licenses"))
		must(run(manager, "--sdk_root="+sdk, "platform-tools"))
	}

	fmt.Println("Node:", nodeBin, "\nJava:", javaHome, "\nSDK: ", sdk)

	appDir := filepath.Join(home, "app")
	must(fs.WalkDir(app, ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		f, err := app.Open(p)
		if err != nil {
			return err
		}
		defer f.Close()
		save(filepath.Join(appDir, p), 0o644, f)
		return nil
	}))

	const addr = "127.0.0.1:3000"
	if c, err := net.Dial("tcp", addr); err == nil {
		c.Close()
		must(fmt.Errorf("port 3000 is already in use. Is html2apk already running?"))
	}
	go func() {
		for i := 0; i < 100; i++ {
			time.Sleep(200 * time.Millisecond)
			if c, err := net.Dial("tcp", addr); err == nil {
				c.Close()
				url := "http://localhost:3000"
				switch runtime.GOOS {
				case "windows":
					exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
				case "darwin":
					exec.Command("open", url).Start()
				default:
					exec.Command("xdg-open", url).Start()
				}
				return
			}
		}
	}()
	must(run(filepath.Join(nodeBin, pick("node.exe", "node", "node")), filepath.Join(appDir, "packager.js")))
}
