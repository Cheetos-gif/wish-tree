// Package web turns results and errors into API Gateway proxy responses with the
// spec's envelope and error shape.
package web

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"

	"github.com/aws/aws-lambda-go/events"

	"github.com/Cheetos-gif/wish-tree/backend/internal/api"
	"github.com/Cheetos-gif/wish-tree/backend/internal/auth"
	"github.com/Cheetos-gif/wish-tree/backend/internal/wish"
)

// Response is an API Gateway proxy response.
type Response = events.APIGatewayProxyResponse

// Responder writes JSON responses. AllowOrigin is the CORS origin (the frontend URL).
type Responder struct {
	AllowOrigin string
	Log         *slog.Logger
}

func (r Responder) headers() map[string]string {
	h := map[string]string{"Content-Type": "application/json"}
	if r.AllowOrigin != "" {
		h["Access-Control-Allow-Origin"] = r.AllowOrigin
		h["Vary"] = "Origin"
	}
	return h
}

func (r Responder) logger() *slog.Logger {
	if r.Log != nil {
		return r.Log
	}
	return slog.Default()
}

// JSON writes v with the given status.
func (r Responder) JSON(status int, v any) Response {
	body, err := json.Marshal(v)
	if err != nil {
		r.logger().Error("encode response", "err", err)
		return Response{StatusCode: http.StatusInternalServerError, Headers: r.headers(),
			Body: `{"error":{"code":"internal_error","message":"Internal server error"}}`}
	}
	return Response{StatusCode: status, Headers: r.headers(), Body: string(body)}
}

// NoContent writes an empty response, such as 204.
func (r Responder) NoContent(status int) Response {
	h := r.headers()
	delete(h, "Content-Type")
	return Response{StatusCode: status, Headers: h}
}

func errorBody(code api.ErrorCode, msg string, details ...api.FieldError) api.Error {
	e := api.Error{Error: api.ErrorBody{Code: code, Message: msg}}
	if len(details) > 0 {
		e.Error.Details = &details
	}
	return e
}

// Error maps an error to its status and the spec's error shape. Unexpected errors are
// logged and returned as a generic 500.
func (r Responder) Error(ctx context.Context, err error) Response {
	var ve *wish.ValidationError
	var se *wish.StateError
	var nf *wish.NotFoundError
	switch {
	case errors.As(err, &ve):
		return r.JSON(http.StatusBadRequest, errorBody(api.ErrorCodeValidationError, ve.Error(),
			api.FieldError{Field: ve.Field, Message: ve.Message}))
	case errors.Is(err, auth.ErrUnauthenticated):
		return r.JSON(http.StatusUnauthorized, errorBody(api.ErrorCodeUnauthorized, "Sign in first"))
	case errors.Is(err, auth.ErrNoNGO):
		return r.JSON(http.StatusForbidden, errorBody(api.ErrorCodeForbidden, "No NGO is linked to your account yet. Ask an admin to set it."))
	case errors.Is(err, auth.ErrWrongGroup):
		return r.JSON(http.StatusForbidden, errorBody(api.ErrorCodeForbidden, "Your account can't do this"))
	case errors.Is(err, wish.ErrForbidden):
		return r.JSON(http.StatusForbidden, errorBody(api.ErrorCodeForbidden, "This wish belongs to another NGO"))
	case errors.As(err, &nf):
		return r.JSON(http.StatusNotFound, errorBody(api.ErrorCodeNotFound, nf.Msg))
	case errors.Is(err, wish.ErrNotFound):
		return r.JSON(http.StatusNotFound, errorBody(api.ErrorCodeNotFound, "Wish not found"))
	case errors.Is(err, wish.ErrNoteNotReady):
		return r.JSON(http.StatusConflict, errorBody(api.ErrorCodeNoteNotReady,
			"The thank-you note is still being prepared. Try again in a minute, or mark the gift delivered without it."))
	case errors.As(err, &se):
		return r.JSON(http.StatusConflict, errorBody(api.ErrorCodeConflict, se.Msg))
	case errors.Is(err, wish.ErrConflict):
		return r.JSON(http.StatusConflict, errorBody(api.ErrorCodeConflict, "The wish changed in the meantime. Reload and try again."))
	default:
		r.logger().ErrorContext(ctx, "unhandled error", "err", err)
		return r.JSON(http.StatusInternalServerError, errorBody(api.ErrorCodeInternalError, "Internal server error"))
	}
}

// DecodeJSON strictly decodes a JSON object body into v (unknown fields rejected).
func DecodeJSON(req events.APIGatewayProxyRequest, v any) error {
	raw := req.Body
	if req.IsBase64Encoded {
		b, err := base64.StdEncoding.DecodeString(raw)
		if err != nil {
			return wish.Invalid("body", "not valid base64")
		}
		raw = string(b)
	}
	if strings.TrimSpace(raw) == "" {
		return wish.Invalid("body", "a JSON body is required")
	}
	dec := json.NewDecoder(strings.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		return wish.Invalid("body", "must be a JSON object matching the schema")
	}
	if dec.More() {
		return wish.Invalid("body", "must be a single JSON object")
	}
	return nil
}
