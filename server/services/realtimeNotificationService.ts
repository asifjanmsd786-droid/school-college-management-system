export interface RealtimeNotificationEvent {
  id: string;
  created_at?: string;
}

type NotificationSubscriber = {
  userIds: Set<string>;
  role: string;
  send: (event: RealtimeNotificationEvent) => void;
};

const subscribers = new Set<NotificationSubscriber>();

export function buildNotificationVisibilityFilter(userRole:string,allowedUserIds:string[]):Record<string,unknown>{
  const broadcastRecipient={$or:[{user_id:''},{user_id:null},{user_id:{$exists:false}}]};
  const clauses:Record<string,unknown>[]=[
    {user_id:{$in:allowedUserIds}},
    {role:'all',...broadcastRecipient},
  ];
  if(userRole==='admin'||userRole==='super_admin')clauses.push({role:'admin',...broadcastRecipient});
  return {$or:clauses};
}

/**
 * Publishes only a notification identifier. The browser then reloads the
 * authenticated notification/task data through the normal API.
 */
export function publishNotificationEvent(notification: {
  _id?: unknown;
  id?: unknown;
  user_id?: unknown;
  role?: unknown;
  created_at?: unknown;
}): void {
  const id = String(notification._id || notification.id || '').trim();
  if (!id) return;

  const userId = String(notification.user_id || '').trim();
  const notificationRole = String(notification.role || '').trim();
  const event: RealtimeNotificationEvent = {
    id,
    ...(notification.created_at
      ? { created_at: new Date(notification.created_at as any).toISOString() }
      : {}),
  };

  for (const subscriber of subscribers) {
    const directRecipient = Boolean(userId && subscriber.userIds.has(userId));
    // A direct recipient always takes precedence over the schema's default role='all'.
    const everyone = !userId && notificationRole === 'all';
    const administrators =
      !userId && notificationRole === 'admin' &&
      (subscriber.role === 'admin' || subscriber.role === 'super_admin');

    if (directRecipient || everyone || administrators) {
      try {
        subscriber.send(event);
      } catch {
        subscribers.delete(subscriber);
      }
    }
  }
}

export function subscribeToNotifications(
  userIds: string[],
  role: string,
  send: (event: RealtimeNotificationEvent) => void
): () => void {
  const subscriber: NotificationSubscriber = {
    userIds: new Set(userIds.filter(Boolean)),
    role,
    send,
  };

  subscribers.add(subscriber);
  return () => subscribers.delete(subscriber);
}

/** Test helper; does not expose subscriber data. */
export function getRealtimeNotificationSubscriberCount(): number {
  return subscribers.size;
}

export function notificationContextChanged(
  previous: { role: string; userIds: string[] },
  current: { role: string; userIds: string[] } | null,
): boolean {
  if (!current || previous.role !== current.role) return true;
  const previousIds = new Set(previous.userIds.filter(Boolean));
  const currentIds = new Set(current.userIds.filter(Boolean));
  if (previousIds.size !== currentIds.size) return true;
  for (const id of previousIds) {
    if (!currentIds.has(id)) return true;
  }
  return false;
}
