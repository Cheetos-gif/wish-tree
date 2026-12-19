import { lazy } from 'react';
import { Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import RequireGroup from './components/RequireGroup';
import WishBoard from './pages/WishBoard';
import WishDetail from './pages/WishDetail';
import type { Group } from './auth/types';

const SIGNED_IN_GROUPS: readonly Group[] = ['donor', 'ngo'];

// The wish board and a wish's page are where visitors land, so they come with the app: a
// separate chunk would hold the first paint of the board for one more round trip. Every other
// route is its own chunk: donors on phones never download the NGO screens.
const ClaimConfirmation = lazy(() => import('./pages/ClaimConfirmation'));
const MyWishes = lazy(() => import('./pages/MyWishes'));
const StatusThankYou = lazy(() => import('./pages/StatusThankYou'));
// The offline dev server signs in with fixture identities; builds only contain the real page.
const SignIn = lazy(() =>
  __LOCAL_DEV__ ? import('./pages/LocalSignIn') : import('./pages/SignIn'),
);
const NgoDashboard = lazy(() => import('./pages/NgoDashboard'));
const UploadLetters = lazy(() => import('./pages/UploadLetters'));
const NgoWishes = lazy(() => import('./pages/NgoWishes'));
const ReviewWish = lazy(() => import('./pages/ReviewWish'));
const NgoManageWish = lazy(() => import('./pages/NgoManageWish'));
const NgoProfile = lazy(() => import('./pages/NgoProfile'));
const NotificationSettings = lazy(() => import('./pages/NotificationSettings'));
const NotFound = lazy(() => import('./pages/NotFound'));

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<WishBoard />} />
        <Route path="/wishes/:wishId" element={<WishDetail />} />
        <Route path="/sign-in" element={<SignIn />} />

        <Route
          path="/wishes/:wishId/claimed"
          element={
            <RequireGroup group="donor">
              <ClaimConfirmation />
            </RequireGroup>
          }
        />
        <Route
          path="/wishes/:wishId/status"
          element={
            <RequireGroup group="donor">
              <StatusThankYou />
            </RequireGroup>
          }
        />
        <Route
          path="/my-wishes"
          element={
            <RequireGroup group="donor">
              <MyWishes />
            </RequireGroup>
          }
        />

        <Route
          path="/ngo"
          element={
            <RequireGroup group="ngo">
              <NgoDashboard />
            </RequireGroup>
          }
        />
        <Route
          path="/ngo/upload"
          element={
            <RequireGroup group="ngo">
              <UploadLetters />
            </RequireGroup>
          }
        />
        <Route
          path="/ngo/wishes"
          element={
            <RequireGroup group="ngo">
              <NgoWishes />
            </RequireGroup>
          }
        />
        <Route
          path="/ngo/wishes/:wishId/review"
          element={
            <RequireGroup group="ngo">
              <ReviewWish />
            </RequireGroup>
          }
        />
        <Route
          path="/ngo/wishes/:wishId"
          element={
            <RequireGroup group="ngo">
              <NgoManageWish />
            </RequireGroup>
          }
        />
        <Route
          path="/ngo/profile"
          element={
            <RequireGroup group="ngo">
              <NgoProfile />
            </RequireGroup>
          }
        />
        <Route
          path="/notifications"
          element={
            <RequireGroup group={SIGNED_IN_GROUPS}>
              <NotificationSettings />
            </RequireGroup>
          }
        />
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}
