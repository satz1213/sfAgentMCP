'use client';

import { useEffect, useRef } from 'react';
import Message from './Message';

export default function ChatWindow({ messages, loading, loadingRole, onHandoff, handoffLoading }) {
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading]);

  return (
    <div className="chat-window">
      {messages.map((msg) => (
        <Message
          key={msg.id}
          message={msg}
          onHandoff={onHandoff}
          handoffLoading={handoffLoading}
        />
      ))}

      {loading && (
        <div className="message assistant">
          <div className={`avatar ${loadingRole === 'agent' ? 'avatar-agent' : ''}`}>
            {loadingRole === 'agent' ? 'AG' : 'AI'}
          </div>
          <div className={`bubble bubble-assistant ${loadingRole === 'agent' ? 'bubble-agent' : ''} typing-indicator`}>
            <span /><span /><span />
          </div>
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  );
}
