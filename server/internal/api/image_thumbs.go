package api

import (
	"bytes"
	"container/list"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"

	xdraw "golang.org/x/image/draw"
	_ "golang.org/x/image/webp"

	"aivory/server/internal/fileguard"
	"aivory/server/internal/store"
)

// Gallery thumbnails. The drawing gallery used to load every generated image
// at full size (often several megabytes each). It now loads a tiny preview
// first, then a tile-sized JPEG; the original is only fetched when the
// conversation is opened.
const (
	thumbTinyWidth  = 32
	thumbTileWidth  = 512
	thumbMaxPixels  = 40 << 20 // refuse to decode anything larger (40 MP)
	thumbCacheBytes = 32 << 20
)

var errThumbUnsupported = errors.New("image cannot be thumbnailed")

// thumbAllowedWidths are the only sizes the endpoint makes, so a client
// cannot fill the cache with arbitrary widths.
func thumbWidthAllowed(w int) bool { return w == thumbTinyWidth || w == thumbTileWidth }

type thumbSet map[int][]byte

func (s thumbSet) bytes() int {
	n := 0
	for _, b := range s {
		n += len(b)
	}
	return n
}

type thumbCacheEntry struct {
	key  string
	set  thumbSet
	size int
}

type thumbCall struct {
	done chan struct{}
	set  thumbSet
	err  error
}

// thumbCache is a small in-memory LRU. Browsers keep their own copy and
// revalidate with the ETag, so a cold server cache only costs one decode.
type thumbCache struct {
	mu       sync.Mutex
	order    *list.List
	items    map[string]*list.Element
	bytes    int
	limit    int
	inflight map[string]*thumbCall
	decode   chan struct{}
}

var galleryThumbs = newThumbCache(thumbCacheBytes, 2)

func newThumbCache(limit, decoders int) *thumbCache {
	return &thumbCache{
		order:    list.New(),
		items:    map[string]*list.Element{},
		limit:    limit,
		inflight: map[string]*thumbCall{},
		decode:   make(chan struct{}, decoders),
	}
}

// get returns the thumbnails for key, making them at most once per key even
// when several requests arrive together (the tiny and tile sizes usually do).
func (c *thumbCache) get(key string, build func() (thumbSet, error)) (thumbSet, error) {
	c.mu.Lock()
	if el, ok := c.items[key]; ok {
		c.order.MoveToFront(el)
		set := el.Value.(*thumbCacheEntry).set
		c.mu.Unlock()
		return set, nil
	}
	if call, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		<-call.done
		return call.set, call.err
	}
	call := &thumbCall{done: make(chan struct{})}
	c.inflight[key] = call
	c.mu.Unlock()

	c.decode <- struct{}{}
	call.set, call.err = build()
	<-c.decode

	c.mu.Lock()
	delete(c.inflight, key)
	if call.err == nil {
		entry := &thumbCacheEntry{key: key, set: call.set, size: call.set.bytes()}
		c.items[key] = c.order.PushFront(entry)
		c.bytes += entry.size
		for c.bytes > c.limit && c.order.Len() > 1 {
			oldest := c.order.Back()
			old := oldest.Value.(*thumbCacheEntry)
			c.order.Remove(oldest)
			delete(c.items, old.key)
			c.bytes -= old.size
		}
	}
	c.mu.Unlock()
	close(call.done)
	return call.set, call.err
}

// resolveLocalArtifact returns the local path of a stored artifact, or an
// error for remote or missing files.
func resolveLocalArtifact(d Deps, storagePath string) (string, os.FileInfo, error) {
	full, err := fileguard.ResolveExisting(storagePath, d.Config.ArtifactDir)
	if err != nil {
		return "", nil, err
	}
	info, err := os.Stat(full)
	if err != nil {
		return "", nil, err
	}
	if !info.Mode().IsRegular() {
		return "", nil, errThumbUnsupported
	}
	return full, info, nil
}

// imageArtifactDimensions reads only the file header, so listing a page of
// images stays cheap.
func imageArtifactDimensions(d Deps, storagePath string) (int, int, bool) {
	full, _, err := resolveLocalArtifact(d, storagePath)
	if err != nil {
		return 0, 0, false
	}
	f, err := os.Open(full)
	if err != nil {
		return 0, 0, false
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > thumbMaxPixels {
		return 0, 0, false
	}
	return cfg.Width, cfg.Height, true
}

// decorateGalleryImages fills the URLs and, for local raster files, the
// dimensions and thumbnail URL.
func decorateGalleryImages(d Deps, imgs []store.AdminImageArtifact) {
	for i := range imgs {
		imgs[i].URL = "/api/artifacts/" + imgs[i].ID
		if !strings.HasPrefix(safeMIMEType(imgs[i].Filename), "image/") {
			continue
		}
		if w, h, ok := imageArtifactDimensions(d, imgs[i].StoragePath); ok {
			imgs[i].Width, imgs[i].Height = w, h
			imgs[i].ThumbURL = "/api/artifacts/" + imgs[i].ID + "/thumb"
		}
	}
}

func makeGalleryThumbs(full string) (thumbSet, error) {
	f, err := os.Open(full)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	cfg, _, err := image.DecodeConfig(f)
	if err != nil || cfg.Width <= 0 || cfg.Height <= 0 || cfg.Width*cfg.Height > thumbMaxPixels {
		return nil, errThumbUnsupported
	}
	if _, err := f.Seek(0, 0); err != nil {
		return nil, err
	}
	src, _, err := image.Decode(f)
	if err != nil {
		return nil, errThumbUnsupported
	}
	tile := scaleOnto(src, thumbTileWidth, xdraw.CatmullRom)
	tiny := scaleOnto(tile, thumbTinyWidth, xdraw.BiLinear)
	set := thumbSet{}
	for w, img := range map[int]image.Image{thumbTileWidth: tile, thumbTinyWidth: tiny} {
		quality := 82
		if w == thumbTinyWidth {
			quality = 60
		}
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: quality}); err != nil {
			return nil, err
		}
		set[w] = buf.Bytes()
	}
	return set, nil
}

// scaleOnto draws src at width w (never upscaling) over white, so transparent
// images keep a clean ground once they become JPEGs.
func scaleOnto(src image.Image, w int, scaler xdraw.Scaler) image.Image {
	b := src.Bounds()
	if w > b.Dx() {
		w = b.Dx()
	}
	h := int(float64(b.Dy())*float64(w)/float64(b.Dx()) + 0.5)
	if h < 1 {
		h = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(color.White), image.Point{}, draw.Src)
	scaler.Scale(dst, dst.Bounds(), src, b, draw.Over, nil)
	return dst
}

// artifactThumbHandler serves a gallery thumbnail with the same access rules
// as downloadArtifactHandler. Responses revalidate on every use (private,
// no-cache plus an ETag), so the browser keeps the bytes but a signed-out or
// different account cannot reuse them.
func artifactThumbHandler(d Deps, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	width := thumbTileWidth
	if raw := r.URL.Query().Get("w"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || !thumbWidthAllowed(n) {
			writeError(w, http.StatusBadRequest, errors.New("unsupported thumbnail width"))
			return
		}
		width = n
	}
	u := authUser(r)
	owner := u.ID
	if u.Role == "admin" {
		owner = ""
	}
	a, err := store.GetArtifact(r.Context(), d.DB, pathParam(r, "id"), owner)
	if err != nil || a == nil {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	if !strings.HasPrefix(safeMIMEType(a.Filename), "image/") {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	full, info, err := resolveLocalArtifact(d, a.StoragePath)
	if err != nil {
		writeError(w, http.StatusNotFound, errNotFound)
		return
	}
	version := fmt.Sprintf("%x-%x", info.Size(), info.ModTime().UnixNano())
	etag := fmt.Sprintf(`"t%d-%s"`, width, version)
	w.Header().Set("Cache-Control", "private, no-cache")
	w.Header().Set("ETag", etag)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if match := r.Header.Get("If-None-Match"); match != "" && strings.Contains(match, etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	set, err := galleryThumbs.get(a.ID+"|"+version, func() (thumbSet, error) { return makeGalleryThumbs(full) })
	if err != nil || len(set[width]) == 0 {
		writeError(w, http.StatusUnsupportedMediaType, errThumbUnsupported)
		return
	}
	body := set[width]
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(body)
}
