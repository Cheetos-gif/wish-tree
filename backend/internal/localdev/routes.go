package localdev

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"

	"github.com/aws/aws-lambda-go/events"
	"github.com/getkin/kin-openapi/openapi3"
	"github.com/getkin/kin-openapi/openapi3filter"
	"github.com/getkin/kin-openapi/routers"

	"github.com/Cheetos-gif/wish-tree/backend/internal/handler"
)

// maxBodyBytes bounds a request body. Every API body is a small JSON object.
const maxBodyBytes = 1 << 20

// operation is the signature every HTTP handler method of handler.API has.
type operation func(context.Context, handler.Request) (handler.Response, error)

// operations maps each spec operationId to its handler. It must cover the spec exactly:
// buildRoutes fails on a missing, duplicate or unused entry.
func operations(a *handler.API) map[string]operation {
	return map[string]operation{
		"health":                 a.Health,
		"uploadUrl":              a.UploadURL,
		"listWishes":             a.ListWishes,
		"getWish":                a.GetWish,
		"claimWish":              a.ClaimWish,
		"reviewWish":             a.ReviewWish,
		"approveWish":            a.ApproveWish,
		"rejectWish":             a.RejectWish,
		"updateStatus":           a.UpdateStatus,
		"getNgoProfile":          a.GetNGOProfile,
		"putNgoProfile":          a.PutNGOProfile,
		"listNgoWishes":          a.ListNGOWishes,
		"getNgoWish":             a.GetNGOWish,
		"listMyWishes":           a.ListMyWishes,
		"getMyWish":              a.GetMyWish,
		"getPushConfig":          a.GetPushConfig,
		"savePushSubscription":   a.SavePushSubscription,
		"deletePushSubscription": a.DeletePushSubscription,
		"sendTestPush":           a.SendTestPush,
	}
}

// loadSpec reads openapi.yaml, resolves its shared refs, and relabels it 3.0.1 without servers,
// as infra/lib/api-definition.ts does for API Gateway.
func loadSpec(ctx context.Context, path string) (*openapi3.T, error) {
	raw, err := os.ReadFile(filepath.Clean(path))
	if err != nil {
		return nil, fmt.Errorf("read OpenAPI spec: %w", err)
	}
	loader := openapi3.NewLoader()
	loader.Context = ctx
	loader.IsExternalRefsAllowed = false
	doc, err := loader.LoadFromData(raw)
	if err != nil {
		return nil, fmt.Errorf("load OpenAPI spec: %w", err)
	}
	doc.OpenAPI = "3.0.1"
	doc.Servers = nil
	if err := doc.Validate(ctx); err != nil {
		return nil, fmt.Errorf("validate OpenAPI spec: %w", err)
	}
	return doc, nil
}

// errorBody is the spec's Error shape.
type errorBody struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// Gateway-equivalent errors, with the messages production API Gateway returns.
const (
	msgNoRoute      = "No such route."
	msgBadParameter = "A required parameter is missing or not valid."
	msgBadBody      = "The request body is not valid."
	msgSignIn       = "Sign in first."
	msgTooLarge     = "The request body is too large."
)

// router serves the spec's routes, the local session routes and /cdn.
type router struct {
	cfg      Config
	api      map[string]operation
	sessions *sessions
	objects  objectGetter
	log      *slog.Logger
}

// buildRoutes registers one ServeMux pattern per spec operation plus the local-only routes.
// Anything else, including a known path with another method, is the gateway's 404.
func (rt *router) buildRoutes(doc *openapi3.T) (*http.ServeMux, error) {
	mux := http.NewServeMux()
	used := map[string]bool{}
	paths := doc.Paths.Map()
	keys := make([]string, 0, len(paths))
	for p := range paths {
		keys = append(keys, p)
	}
	sort.Strings(keys)
	for _, path := range keys {
		item := paths[path]
		ops := item.Operations()
		methods := make([]string, 0, len(ops))
		for m := range ops {
			methods = append(methods, m)
		}
		sort.Strings(methods)
		for _, method := range methods {
			op := ops[method]
			id := op.OperationID
			fn, ok := rt.api[id]
			if !ok {
				return nil, fmt.Errorf("no handler for %s %s (operationId %q)", method, path, id)
			}
			if used[id] {
				return nil, fmt.Errorf("operationId %q is used twice in the spec", id)
			}
			used[id] = true
			route := &routers.Route{Spec: doc, Path: path, PathItem: item, Method: method, Operation: op}
			mux.Handle(method+" "+path, rt.serveOperation(route, fn))
		}
		// CORS preflight, answered like API Gateway's mock integration.
		mux.HandleFunc("OPTIONS "+path, rt.preflight)
	}
	var unused []string
	for id := range rt.api {
		if !used[id] {
			unused = append(unused, id)
		}
	}
	if len(unused) > 0 {
		sort.Strings(unused)
		return nil, fmt.Errorf("handlers without a route in the spec: %s", strings.Join(unused, ", "))
	}
	mux.HandleFunc("POST /__local/session", rt.createSession)
	mux.HandleFunc("GET /__local/session", rt.getSession)
	mux.HandleFunc("DELETE /__local/session", rt.deleteSession)
	mux.HandleFunc("GET /cdn/{key...}", rt.serveCDN)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		rt.writeError(w, http.StatusNotFound, "not_found", msgNoRoute)
	})
	return mux, nil
}

func (rt *router) corsHeaders(h http.Header) {
	h.Set("Access-Control-Allow-Origin", rt.cfg.WebOrigin)
	h.Set("Vary", "Origin")
}

func (rt *router) preflight(w http.ResponseWriter, _ *http.Request) {
	rt.corsHeaders(w.Header())
	w.Header().Set("Access-Control-Allow-Headers", "Content-Type,Authorization")
	w.Header().Set("Access-Control-Allow-Methods", "GET,POST,PUT,PATCH,DELETE,OPTIONS")
	w.WriteHeader(http.StatusNoContent)
}

func (rt *router) writeError(w http.ResponseWriter, status int, code, msg string) {
	var b errorBody
	b.Error.Code = code
	b.Error.Message = msg
	rt.writeJSON(w, status, b)
}

func (rt *router) writeJSON(w http.ResponseWriter, status int, v any) {
	body, err := json.Marshal(v)
	if err != nil {
		status = http.StatusInternalServerError
		body = []byte(`{"error":{"code":"internal_error","message":"Internal server error"}}`)
	}
	rt.corsHeaders(w.Header())
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// readBody reads at most maxBodyBytes. tooLarge is true when the body is bigger.
func readBody(w http.ResponseWriter, r *http.Request) (body []byte, tooLarge bool, err error) {
	if r.Body == nil {
		return nil, false, nil
	}
	body, err = io.ReadAll(http.MaxBytesReader(w, r.Body, maxBodyBytes))
	var mbe *http.MaxBytesError
	if errors.As(err, &mbe) {
		return nil, true, nil
	}
	return body, false, err
}

// authResult carries the session identity from kin-openapi's AuthenticationFunc to the bridge.
type authResult struct{ id *identity }

var errNoSession = errors.New("no valid local session")

// serveOperation validates the request against the spec (security first, like the gateway's
// authorizer), then calls the existing handler with an API Gateway proxy event.
func (rt *router) serveOperation(route *routers.Route, fn operation) http.Handler {
	_, hasWishID := pathParamNames(route.Path)["wishId"]
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, tooLarge, err := readBody(w, r)
		if tooLarge {
			rt.writeError(w, http.StatusRequestEntityTooLarge, "payload_too_large", msgTooLarge)
			return
		}
		if err != nil {
			rt.writeError(w, http.StatusBadRequest, "validation_error", msgBadBody)
			return
		}
		pathParams := map[string]string{}
		if hasWishID {
			pathParams["wishId"] = r.PathValue("wishId")
		}

		result := &authResult{}
		vr := r.Clone(r.Context())
		vr.Body = io.NopCloser(strings.NewReader(string(body)))
		input := &openapi3filter.RequestValidationInput{
			Request:    vr,
			PathParams: pathParams,
			Route:      route,
			Options: &openapi3filter.Options{
				SkipSettingDefaults: true,
				AuthenticationFunc: func(_ context.Context, _ *openapi3filter.AuthenticationInput) error {
					id, _, ok := rt.sessions.lookup(r.Header.Get("Authorization"))
					if !ok {
						return errNoSession
					}
					result.id = &id
					return nil
				},
			},
		}
		if err := openapi3filter.ValidateRequest(r.Context(), input); err != nil {
			var sec *openapi3filter.SecurityRequirementsError
			var reqErr *openapi3filter.RequestError
			switch {
			case errors.As(err, &sec):
				rt.writeError(w, http.StatusUnauthorized, "unauthorized", msgSignIn)
			case errors.As(err, &reqErr) && reqErr.RequestBody != nil:
				rt.writeError(w, http.StatusBadRequest, "validation_error", msgBadBody)
			default:
				rt.writeError(w, http.StatusBadRequest, "validation_error", msgBadParameter)
			}
			return
		}

		ev := toEvent(r, route.Path, pathParams, body, result.id)
		res, err := fn(r.Context(), ev)
		if err != nil {
			rt.log.ErrorContext(r.Context(), "local handler failed", "operation", route.Operation.OperationID, "err", err)
			rt.writeError(w, http.StatusInternalServerError, "internal_error", "Internal server error")
			return
		}
		writeResponse(w, res)
	})
}

// pathParamNames returns the {names} in a spec path.
func pathParamNames(path string) map[string]struct{} {
	out := map[string]struct{}{}
	for _, seg := range strings.Split(path, "/") {
		if strings.HasPrefix(seg, "{") && strings.HasSuffix(seg, "}") {
			out[strings.TrimSuffix(strings.TrimPrefix(seg, "{"), "}")] = struct{}{}
		}
	}
	return out
}

// toEvent maps an HTTP request to the API Gateway proxy event the handlers expect. Claims come
// only from the server's session, never from a request header.
func toEvent(r *http.Request, resource string, pathParams map[string]string, body []byte, id *identity) events.APIGatewayProxyRequest {
	ev := events.APIGatewayProxyRequest{
		Resource:   resource,
		Path:       r.URL.Path,
		HTTPMethod: r.Method,
		RequestContext: events.APIGatewayProxyRequestContext{
			ResourcePath: resource,
			HTTPMethod:   r.Method,
			Path:         r.URL.Path,
			Stage:        "local",
			RequestID:    requestID(),
		},
	}
	if len(r.Header) > 0 {
		ev.Headers = map[string]string{}
		ev.MultiValueHeaders = map[string][]string{}
		for k, v := range r.Header {
			ev.Headers[k] = v[len(v)-1]
			ev.MultiValueHeaders[k] = append([]string(nil), v...)
		}
	}
	if q := r.URL.Query(); len(q) > 0 {
		ev.QueryStringParameters = map[string]string{}
		ev.MultiValueQueryStringParameters = map[string][]string{}
		for k, v := range q {
			ev.QueryStringParameters[k] = v[len(v)-1]
			ev.MultiValueQueryStringParameters[k] = append([]string(nil), v...)
		}
	}
	if len(pathParams) > 0 {
		ev.PathParameters = pathParams
	}
	if len(body) > 0 {
		if utf8.Valid(body) {
			ev.Body = string(body)
		} else {
			ev.Body = base64.StdEncoding.EncodeToString(body)
			ev.IsBase64Encoded = true
		}
	}
	if id != nil {
		ev.RequestContext.Authorizer = map[string]any{"claims": id.claims()}
	}
	return ev
}

func requestID() string {
	b := make([]byte, 8)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// writeResponse writes a proxy response, decoding the body only when it says it is Base64.
func writeResponse(w http.ResponseWriter, res handler.Response) {
	h := w.Header()
	for k, v := range res.Headers {
		h.Set(k, v)
	}
	for k, vs := range res.MultiValueHeaders {
		h.Del(k)
		for _, v := range vs {
			h.Add(k, v)
		}
	}
	body := []byte(res.Body)
	if res.IsBase64Encoded {
		decoded, err := base64.StdEncoding.DecodeString(res.Body)
		if err != nil {
			h.Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":{"code":"internal_error","message":"Internal server error"}}`))
			return
		}
		body = decoded
	}
	status := res.StatusCode
	if status == 0 {
		status = http.StatusOK
	}
	w.WriteHeader(status)
	_, _ = w.Write(body)
}
