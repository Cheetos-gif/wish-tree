package localdev

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
)

// sessionResponse has the frontend Session shape. expiresAt is seconds since the epoch.
type sessionResponse struct {
	Sub       string   `json:"sub"`
	Email     string   `json:"email"`
	Name      string   `json:"name,omitempty"`
	Groups    []string `json:"groups"`
	NGOID     string   `json:"ngoId,omitempty"`
	IDToken   string   `json:"idToken"`
	ExpiresAt int64    `json:"expiresAt"`
}

func newSessionResponse(id identity, token string, expires time.Time) sessionResponse {
	return sessionResponse{
		Sub: id.Sub, Email: id.Email, Name: id.Name, Groups: []string{string(id.Group)},
		NGOID: id.NGOID, IDToken: token, ExpiresAt: expires.Unix(),
	}
}

// originAllowed accepts requests without an Origin header (same-origin GETs, curl) and
// requests from the configured loopback web origin.
func (rt *router) originAllowed(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	return origin == "" || rt.cfg.loopbackOrigins()[origin]
}

// createSession signs in as one of the fixed local identities. Only these exist.
func (rt *router) createSession(w http.ResponseWriter, r *http.Request) {
	if !rt.originAllowed(r) {
		rt.writeError(w, http.StatusForbidden, "forbidden", "This origin can't use local sign-in.")
		return
	}
	body, tooLarge, err := readBody(w, r)
	if tooLarge {
		rt.writeError(w, http.StatusRequestEntityTooLarge, "payload_too_large", msgTooLarge)
		return
	}
	var in struct {
		Email string `json:"email"`
	}
	if err != nil || json.Unmarshal(body, &in) != nil {
		rt.writeError(w, http.StatusBadRequest, "validation_error", msgBadBody)
		return
	}
	id, ok := identityByEmail(in.Email)
	if !ok {
		rt.writeError(w, http.StatusUnauthorized, "unauthorized", "Unknown local identity.")
		return
	}
	token, expires, err := rt.sessions.create(id)
	if err != nil {
		rt.log.ErrorContext(r.Context(), "create local session", "err", err)
		rt.writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	rt.writeJSON(w, http.StatusOK, newSessionResponse(id, token, expires))
}

// getSession returns the session for the raw Authorization token.
func (rt *router) getSession(w http.ResponseWriter, r *http.Request) {
	if !rt.originAllowed(r) {
		rt.writeError(w, http.StatusForbidden, "forbidden", "This origin can't use local sign-in.")
		return
	}
	token := r.Header.Get("Authorization")
	id, expires, ok := rt.sessions.lookup(token)
	if !ok {
		rt.writeError(w, http.StatusUnauthorized, "unauthorized", msgSignIn)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	rt.writeJSON(w, http.StatusOK, newSessionResponse(id, token, expires))
}

// deleteSession signs out. It always answers 204 for an allowed origin.
func (rt *router) deleteSession(w http.ResponseWriter, r *http.Request) {
	if !rt.originAllowed(r) {
		rt.writeError(w, http.StatusForbidden, "forbidden", "This origin can't use local sign-in.")
		return
	}
	if err := rt.sessions.revoke(r.Header.Get("Authorization")); err != nil {
		rt.log.ErrorContext(r.Context(), "revoke local session", "err", err)
		rt.writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error")
		return
	}
	rt.corsHeaders(w.Header())
	w.WriteHeader(http.StatusNoContent)
}

// objectGetter reads objects from the redacted bucket (implemented by *s3.Client).
type objectGetter interface {
	GetObject(ctx context.Context, in *s3.GetObjectInput, optFns ...func(*s3.Options)) (*s3.GetObjectOutput, error)
}

// cdnPrefixes are the only keys the local CDN serves: redacted letters and thank-you notes.
var cdnPrefixes = []string{"wishes/", "thank-you/"}

// validCDNKey accepts keys like wishes/demo-01.png: a known prefix, then path segments of
// letters, digits, '.', '_' and '-', with no empty, '.' or '..' segment.
func validCDNKey(key string) bool {
	if len(key) == 0 || len(key) > 512 {
		return false
	}
	prefixed := false
	for _, p := range cdnPrefixes {
		if strings.HasPrefix(key, p) && len(key) > len(p) {
			prefixed = true
		}
	}
	if !prefixed {
		return false
	}
	for _, seg := range strings.Split(key, "/") {
		if seg == "" || seg == "." || seg == ".." {
			return false
		}
		for _, c := range seg {
			ok := c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == '-'
			if !ok {
				return false
			}
		}
	}
	return true
}

// serveCDN streams a redacted image, as CloudFront does in production. It never reads the
// letters bucket and never takes a bucket from the request.
func (rt *router) serveCDN(w http.ResponseWriter, r *http.Request) {
	key := r.PathValue("key")
	if !validCDNKey(key) || strings.Contains(r.URL.RawPath, "%") {
		rt.writeError(w, http.StatusNotFound, "not_found", "No such image.")
		return
	}
	out, err := rt.objects.GetObject(r.Context(), &s3.GetObjectInput{
		Bucket: aws.String(rt.cfg.RedactedBucket),
		Key:    aws.String(key),
	})
	if err != nil {
		if isNotFound(err) {
			rt.writeError(w, http.StatusNotFound, "not_found", "No such image.")
			return
		}
		rt.log.ErrorContext(r.Context(), "local cdn read failed", "err", err)
		rt.writeError(w, http.StatusBadGateway, "internal_error", "The image store did not answer.")
		return
	}
	defer func() { _ = out.Body.Close() }()
	h := w.Header()
	h.Set("Content-Type", aws.ToString(out.ContentType))
	if out.ContentType == nil {
		h.Set("Content-Type", "application/octet-stream")
	}
	if out.ContentLength != nil {
		h.Set("Content-Length", strconv.FormatInt(*out.ContentLength, 10))
	}
	if out.ETag != nil {
		h.Set("ETag", *out.ETag)
	}
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "no-cache")
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, out.Body)
	}
}

// isNotFound reports an S3 "no such key/bucket" or a plain 404.
func isNotFound(err error) bool {
	var nsk *s3types.NoSuchKey
	var nf *s3types.NotFound
	if errors.As(err, &nsk) || errors.As(err, &nf) {
		return true
	}
	var ae smithy.APIError
	if errors.As(err, &ae) {
		switch ae.ErrorCode() {
		case "NoSuchKey", "NotFound", "NoSuchBucket", "404":
			return true
		}
	}
	return false
}
