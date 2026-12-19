package mail

import (
	"os"
	"strings"
	"testing"
)

func TestMessagesNeedBothLanguages(t *testing.T) {
	for name, raw := range map[string]string{
		"no Hindi":   `{"a": {"en": "Hi"}}`,
		"blank text": `{"a": {"en": "Hi", "hi": " "}}`,
		"not JSON":   `{"a": "Hi"}`,
	} {
		t.Run(name, func(t *testing.T) {
			defer func() {
				if recover() == nil {
					t.Error("accepted")
				}
			}()
			mustLoadMessages([]byte(raw))
		})
	}
	if m := mustLoadMessages([]byte(`{"_comment": "x", "a": {"en": "Hi", "hi": "नमस्ते"}}`)); len(m) != 1 {
		t.Errorf("messages %v", m)
	}
}

// Every key in messages.json is used, so the file holds no stale text.
func TestEveryMessageIsUsed(t *testing.T) {
	src, err := os.ReadFile("mail.go")
	if err != nil {
		t.Fatal(err)
	}
	code := string(src) + layoutHTML
	for key := range messages {
		if !strings.Contains(code, `"`+key+`"`) {
			t.Errorf("messages.json key %q is not used", key)
		}
	}
}

func TestNameIsReplaced(t *testing.T) {
	if got := tr("greeting", "hi", "Asha"); got != "नमस्ते Asha," {
		t.Errorf("got %q", got)
	}
	if got := tr("nope", "en"); got != "!missing:nope!" {
		t.Errorf("got %q", got)
	}
}
