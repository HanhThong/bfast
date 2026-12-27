import { createRoot } from 'react-dom/client';
import { AuditApp } from './components/auditApp';
import './style.css';

const container = document.getElementById('root');
if (container) {
	createRoot(container).render(<AuditApp />);
}
