// The HTTP surface for scheduling a message to a session, mounted by the app.
export { default as scheduledMessagesRoutes } from './scheduled-messages.routes.js';

// The timer that sends them, started and stopped with the server.
export {
  initializeScheduledMessageDispatcher,
  closeScheduledMessageDispatcher,
  // Fork: the mobile module sends a queued turn as soon as the run it waited for ends.
  dispatchQueuedMessages,
} from './services/scheduled-message-dispatcher.service.js';
