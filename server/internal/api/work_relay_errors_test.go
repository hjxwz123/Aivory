package api

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestWorkRelayUnreachableErrorsNameNoAddress(t *testing.T) {
	// A port nothing listens on: the connection is refused before anything is sent.
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	closed := "http://" + listener.Addr().String() + "/v1/chat/completions"
	_ = listener.Close()
	_, refused := http.Post(closed, "application/json", strings.NewReader("{}"))
	if refused == nil {
		t.Fatal("expected a connection error")
	}
	if !workConnectFailed(refused) {
		t.Fatalf("a refused connection is a failed connect: %v", refused)
	}
	if message := workUnreachableMessage(refused, false); message != "upstream unreachable" || strings.Contains(message, "127.0.0.1") {
		t.Fatalf("message = %q", message)
	}

	// A server that accepts and never answers: the request was sent, so it is not sent again.
	hang := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Reading the body lets the server notice when the client goes away.
		_, _ = io.Copy(io.Discard, r.Body)
		select {
		case <-r.Context().Done():
		case <-time.After(5 * time.Second):
		}
	}))
	t.Cleanup(func() { hang.CloseClientConnections(); hang.Close() })
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, hang.URL, strings.NewReader("{}"))
	_, sent := http.DefaultClient.Do(req)
	if sent == nil {
		t.Fatal("expected a timeout")
	}
	if workConnectFailed(sent) {
		t.Fatalf("a request that reached the server is not a failed connect: %v", sent)
	}
	if message := workUnreachableMessage(sent, true); message != "upstream unreachable (timed out)" {
		t.Fatalf("message = %q", message)
	}
}

func TestSleepCtxStopsWhenTheRequestEnds(t *testing.T) {
	if !sleepCtx(context.Background(), time.Millisecond) {
		t.Fatal("an uninterrupted wait completes")
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if sleepCtx(ctx, time.Hour) {
		t.Fatal("a cancelled request stops waiting")
	}
}
