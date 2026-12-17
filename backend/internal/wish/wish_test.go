package wish

import "testing"

func TestCanTransition(t *testing.T) {
	all := []Status{PendingReview, Open, Claimed, GiftReceived, Delivered}
	allowed := map[[2]Status]bool{
		{PendingReview, Open}:     true,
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
