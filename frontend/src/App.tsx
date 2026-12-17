import { Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import WishBoard from './pages/WishBoard';
import WishDetail from './pages/WishDetail';
import ClaimConfirmation from './pages/ClaimConfirmation';
import MyWishes from './pages/MyWishes';
import SignIn from './pages/SignIn';
import NgoDashboard from './pages/NgoDashboard';
import UploadLetters from './pages/UploadLetters';
import ReviewWish from './pages/ReviewWish';
import StatusThankYou from './pages/StatusThankYou';

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<WishBoard />} />
        <Route path="/wishes/:wishId" element={<WishDetail />} />
        <Route path="/wishes/:wishId/claimed" element={<ClaimConfirmation />} />
        <Route path="/my-wishes" element={<MyWishes />} />
        <Route path="/sign-in" element={<SignIn />} />
        <Route path="/ngo" element={<NgoDashboard />} />
        <Route path="/ngo/upload" element={<UploadLetters />} />
        <Route path="/ngo/wishes/:wishId/review" element={<ReviewWish />} />
        <Route path="/wishes/:wishId/status" element={<StatusThankYou />} />
      </Route>
    </Routes>
  );
}
