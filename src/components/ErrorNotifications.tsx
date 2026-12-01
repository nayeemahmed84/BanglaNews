import { X, AlertCircle, AlertTriangle, Info } from 'lucide-react';
import { useErrorNotifications } from '../services/errorHandler';
import './ErrorNotifications.css';

export const ErrorNotifications = () => {
  const { notifications, dismiss } = useErrorNotifications();

  if (notifications.length === 0) return null;

  const icons = {
    error: <AlertCircle size={18} aria-hidden="true" />,
    warning: <AlertTriangle size={18} aria-hidden="true" />,
    info: <Info size={18} aria-hidden="true" />,
  };

  return (
    <div className="error-notifications" role="region" aria-label="Notifications">
      {notifications.map((notification) => (
        <div
          key={notification.id}
          className={`error-notification-toast ${notification.type}`}
          role="alert"
        >
          <span className="notification-icon">{icons[notification.type]}</span>
          <div className="notification-content">
            <p>{notification.message}</p>
            {notification.action && (
              <button
                type="button"
                onClick={notification.action.handler}
                className="notification-action"
              >
                {notification.action.label}
              </button>
            )}
          </div>
          {notification.dismissible && (
            <button
              type="button"
              onClick={() => dismiss(notification.id)}
              className="notification-dismiss"
              aria-label="বন্ধ করুন"
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      ))}
    </div>
  );
};

export default ErrorNotifications;
