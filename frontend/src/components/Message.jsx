import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

const markdownComponents = {
  table: ({ children }) => (
    <div className="md-table-wrap">
      <table>{children}</table>
    </div>
  ),
};

export default function Message({ message }) {
  const isUser = message.role === 'user';

  return (
    <div className={`message ${isUser ? 'user' : 'assistant'}`}>
      {!isUser && <div className="avatar">☁️</div>}

      <div className={`bubble ${isUser ? 'bubble-user' : 'bubble-assistant'} ${message.isError ? 'bubble-error' : ''}`}>
        {isUser ? (
          <p className="user-text">{message.text}</p>
        ) : (
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {message.text}
          </ReactMarkdown>
        )}
        <span className="timestamp">{formatTime(message.ts)}</span>
      </div>

      {isUser && <div className="avatar avatar-user">You</div>}
    </div>
  );
}
