import { Route, Routes } from 'react-router-dom';
import Discover from './Discover';
import Inspector from './Inspector';
/** Server Monitoring: the error dashboard (index) and Discover, under one app. */
export default function ServerMonitoring() {
  return (
    <Routes>
      <Route index element={<Inspector />} />
      <Route path="discover" element={<Discover />} />
      <Route path="*" element={<Inspector />} />
    </Routes>
  );
}
