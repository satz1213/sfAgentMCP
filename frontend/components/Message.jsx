'use client';

import ReactMarkdown from 'react-markdown';

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function Message({ message, onHandoff, handoffLoading }) {
  const isUser = message.role === 'user';
  const isAgent = message.role === 'agent';
  const isStatus = message.role === 'status';

  return (
    <div className={`message ${isUser ? 'user' : 'assistant'} ${isStatus ? 'status' : ''}`}>
      {!isUser && !isStatus && (
        <div className={`avatar ${isAgent ? 'avatar-agent' : ''}`}>
          {isAgent ? 'AG' : 'AI'}
        </div>
      )}

      <div className={`bubble ${isUser ? 'bubble-user' : 'bubble-assistant'} ${isAgent ? 'bubble-agent' : ''} ${isStatus ? 'bubble-status' : ''} ${message.isError ? 'bubble-error' : ''}`}>
        {isUser ? (
          <p className="user-text">{message.text}</p>
        ) : (
          <ReactMarkdown>{message.text}</ReactMarkdown>
        )}
        {message.type === 'handoff_offer' && (
          <div className="handoff-actions">
            <button
              className="btn-handoff"
              type="button"
              onClick={() => onHandoff(message)}
              disabled={handoffLoading}
            >
              {handoffLoading ? 'Connecting…' : 'Talk to a live agent'}
            </button>
            <span className="handoff-note">Continues in this chat</span>
          </div>
        )}
        {!isStatus && <span className="timestamp">{formatTime(message.ts)}</span>}
      </div>

      {isUser && <div className="avatar avatar-user">You</div>}
    </div>
  );
}
