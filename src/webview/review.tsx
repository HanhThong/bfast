import { createRoot } from 'react-dom/client';
import { ReviewApp } from './components/reviewApp';
import './style.css';

const container = document.getElementById('root');
if (container) {
	createRoot(container).render(<ReviewApp />);
}
