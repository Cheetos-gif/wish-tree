package wish

import "testing"

func TestCanTransition(t *testing.T) {
	all := []Status{PendingReview, Open, Claimed, GiftReceived, Delivered, Rejected}
	allowed := map[[2]Status]bool{
		{PendingReview, Open}:     true,
		{PendingReview, Rejected}: true,
		{Open, Claimed}:           true,
		{Claimed, GiftReceived}:   true,
		{GiftReceived, Delivered}: true,
	}
	for _, from := range all {
		for _, to := range all {
			t.Run(string(from)+"->"+string(to), func(t *testing.T) {
				if got := CanTransition(from, to); got != allowed[[2]Status{from, to}] {
					t.Errorf("CanTransition(%s, %s) = %v", from, to, got)
				}
			})
		}
	}
}

func TestIsPublic(t *testing.T) {
	want := map[Status]bool{
		PendingReview: false, Rejected: false, Open: true, Claimed: true,
		GiftReceived: true, Delivered: true, Status("Bogus"): false,
	}
	for s, w := range want {
		if got := IsPublic(s); got != w {
			t.Errorf("IsPublic(%s) = %v, want %v", s, got, w)
		}
	}
}
