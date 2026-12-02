import 'dart:async';
import 'package:ai_nexconn_chat_plugin/ai_nexconn_chat_plugin.dart' as nc;
import 'package:flutter/services.dart';
import 'package:flutter/widgets.dart';
import 'api_client.dart';
import 'data.dart';
import 'local_storage.dart';

enum NotificationType {
  contactRequest,
  resolutionReview,
  systemTip,
  chatMessage,
}

class ApexNotification {
  final String id;
  final String title;
  final String body;
  final NotificationType type;
  final DateTime timestamp;
  final String? peerId;
  final String? peerName;
  bool isRead;

  ApexNotification({
    required this.id,
    required this.title,
    required this.body,
    required this.type,
    required this.timestamp,
    this.peerId,
    this.peerName,
    this.isRead = false,
  });

  Map<String, dynamic> toJson() => {
    'id': id,
    'title': title,
    'body': body,
    'type': type.name,
    'timestamp': timestamp.toIso8601String(),
    'peerId': peerId,
    'peerName': peerName,
    'isRead': isRead,
  };

  factory ApexNotification.fromJson(Map<String, dynamic> json) =>
      ApexNotification(
        id: json['id'] as String? ?? UniqueKey().toString(),
        title: json['title'] as String? ?? 'Notification',
        body: json['body'] as String? ?? '',
        type: NotificationType.values.firstWhere(
          (e) => e.name == json['type'],
          orElse: () => NotificationType.systemTip,
        ),
        timestamp:
            DateTime.tryParse(json['timestamp'] as String? ?? '') ??
            DateTime.now(),
        peerId: json['peerId'] as String?,
        peerName: json['peerName'] as String?,
        isRead: json['isRead'] as bool? ?? false,
      );
}

class NotificationService extends ChangeNotifier {
  NotificationService._();
  static final NotificationService instance = NotificationService._();

  static const _channel = MethodChannel('apex/session');
  final List<ApexNotification> _notifications = [];
  final Map<String, int> _channelUnreads = {};
  final Map<String, Map<String, String>> _channelMeta = {};
  final Map<String, String> _targetToChannel = {};
  bool _initialized = false;
  bool _globalConnected = false;
  Future<void>? _connectingGlobal;
  String _connectedUserId = '';
  DateTime _lastMetaRefresh = DateTime.fromMillisecondsSinceEpoch(0);
  String? activeChannelId;

  List<ApexNotification> get notifications => List.unmodifiable(_notifications);
  int get unreadCount => _notifications.where((n) => !n.isRead).length;
  int get totalChatUnread {
    var total = 0;
    for (final entry in _channelUnreads.entries) {
      if (entry.key.startsWith('d') || entry.key.startsWith('c')) {
        total += entry.value;
      }
    }
    return total;
  }

  int get totalAllChannelUnread =>
      _channelUnreads.values.fold(0, (sum, count) => sum + count);

  int unreadForChannel(String channelId) => _channelUnreads[channelId] ?? 0;

  int unreadForFilter(String filter) {
    if (filter == 'People') {
      return _channelUnreads.entries
          .where((e) => e.key.startsWith('d'))
          .fold(0, (s, e) => s + e.value);
    }
    if (filter == 'Groups') {
      return _channelUnreads.entries
          .where((e) => e.key.startsWith('c'))
          .fold(0, (s, e) => s + e.value);
    }
    return totalChatUnread;
  }

  String? resolveChannelForPath(String path) {
    final uri = Uri.tryParse(path.startsWith('/') ? 'https://apex.local$path' : path);
    if (uri != null) {
      final peer = uri.queryParameters['peer'];
      if (peer != null && peer.isNotEmpty) {
        return _targetToChannel['peer:$peer'];
      }
      final contact = uri.queryParameters['contact'];
      if (contact != null && contact.isNotEmpty) {
        return 'd${contact.replaceAll('-', '')}';
      }
      final room = uri.queryParameters['room'];
      if (room != null && room.isNotEmpty) {
        return 'i${room.replaceAll('-', '')}';
      }
      final segs = uri.pathSegments;
      if (segs.length >= 2 && segs[0] == 'communities' && segs[1].isNotEmpty) {
        return 'c${segs[1].replaceAll('-', '')}';
      }
      if (segs.length >= 2 && segs[0] == 'issues' && segs[1].isNotEmpty) {
        return 'i${segs[1].replaceAll('-', '')}';
      }
    }
    return null;
  }

  int unreadForPath(String path) {
    final cid = resolveChannelForPath(path);
    return cid == null ? 0 : (_channelUnreads[cid] ?? 0);
  }

  int unreadForEntry(ApexEntry entry) => unreadForPath(entry.path);

  bool isConnectedAs(String? userId) =>
      _globalConnected && userId != null && userId.isNotEmpty && _connectedUserId == userId;

  @visibleForTesting
  void setChannelUnread(String channelId, int count, {String? peerId}) {
    if (count <= 0) {
      _channelUnreads.remove(channelId);
    } else {
      _channelUnreads[channelId] = count;
    }
    if (peerId != null && peerId.isNotEmpty) {
      _targetToChannel['peer:$peerId'] = channelId;
    }
    notifyListeners();
  }

  Future<void> init() async {
    if (_initialized) return;
    _initialized = true;

    try {
      final saved = await LocalVault.read('apex_notifications');
      if (saved is List) {
        _notifications.clear();
        for (final item in saved) {
          if (item is Map) {
            _notifications.add(
              ApexNotification.fromJson(Map<String, dynamic>.from(item)),
            );
          }
        }
      }
    } catch (_) {}

    try {
      await _channel.invokeMethod('requestNotificationPermission');
    } catch (_) {}

    if (_notifications.isEmpty) {
      addNotification(
        title: 'Welcome to Apex Resolve',
        body:
            'Connect with teammates, create community rooms, or resolve issues with verifiable proof.',
        type: NotificationType.systemTip,
        showSystemNotification: false,
      );
    }
  }

  String _previewText(nc.Message message) {
    final text = message is nc.TextMessage ? (message.text ?? '').trim() : '';
    if (text.isEmpty) return 'Sent you a message.';
    if (text.startsWith('[Media:image|')) return 'Photo attachment';
    if (text.startsWith('[Media:video|')) return 'Video attachment';
    if (text.startsWith('[Media:file|')) return 'File attachment';
    if (text.startsWith('[Sticker:')) {
      final parts = text.replaceAll('[Sticker:', '').replaceAll(']', '').split('|');
      return '${parts.isNotEmpty ? parts[0] : ''} ${parts.length > 1 ? parts[1] : 'Sticker'}'.trim();
    }
    if (text.startsWith('> Replying:')) {
      final idx = text.indexOf('\n');
      return (idx >= 0 ? text.substring(idx + 1) : text).trim();
    }
    return text.length > 120 ? '${text.substring(0, 120)}…' : text;
  }

  void _registerChannels(List<dynamic>? channels) {
    if (channels == null) return;
    var updated = false;
    for (final raw in channels) {
      if (raw is! Map) continue;
      final cid = raw['channelId']?.toString() ?? '';
      final kind = raw['kind']?.toString() ?? '';
      final id = raw['id']?.toString() ?? '';
      final title = raw['title']?.toString() ?? '';
      final path = raw['path']?.toString() ?? '';
      if (cid.isEmpty) continue;
      _channelMeta[cid] = {
        'kind': kind,
        'id': id,
        'title': title,
        'path': path,
      };
      if (kind == 'dm' && id.isNotEmpty) {
        _targetToChannel['peer:$id'] = cid;
      } else if (kind == 'group' && id.isNotEmpty) {
        _targetToChannel['group:$id'] = cid;
      } else if (kind == 'room' && id.isNotEmpty) {
        _targetToChannel['issue:$id'] = cid;
      }
      updated = true;
    }
    if (updated) notifyListeners();
  }

  Future<void> refreshChannelUnreadCounts() async {
    if (!_globalConnected || !nc.NCEngine.isInitialized) return;
    try {
      final q = nc.ChannelsQuery(
        nc.ChannelsQueryParams(
          channelTypes: [nc.ChannelType.group],
          pageSize: 50,
        ),
      );
      final done = Completer<void>();
      await q.loadNextPage((page, error) {
        if (!done.isCompleted) {
          if (error == null || error.code == 0) {
            final list = page?.data ?? <nc.BaseChannel>[];
            for (final ch in list) {
              final cid = ch.channelIdentifier.channelId;
              if (cid.isEmpty) continue;
              if (cid == activeChannelId) continue;
              final count = ch.unreadCount ?? 0;
              if (count > 0) {
                _channelUnreads[cid] = count;
              } else {
                _channelUnreads.remove(cid);
              }
            }
          }
          done.complete();
        }
      });
      await done.future.timeout(const Duration(seconds: 6));
      notifyListeners();
    } catch (_) {}
  }

  Future<void> ensureConnected(Map<String, dynamic> session) async {
    final userId = session['userId']?.toString() ?? '';
    final appKey = session['appKey']?.toString() ?? '';
    final region = session['region']?.toString() ?? 'SG';
    final token = session['token']?.toString() ?? '';
    if (userId.isEmpty || appKey.isEmpty || token.isEmpty) {
      throw StateError('Incomplete chat session.');
    }

    if (!nc.NCEngine.isInitialized) {
      await nc.NCEngine.initialize(
        nc.InitParams(
          appKey: appKey,
          areaCode: nc.AreaCode.values.byName(region.toLowerCase()),
          enablePush: false,
        ),
      );
    }

    nc.NCEngine.addMessageHandler(
      'apex.global',
      nc.MessageHandler(
        onMessageReceived: (e) {
          final cid = e.message.channelId ?? '';
          if (cid.isEmpty) return;
          final sender = e.message.senderUserId ?? '';
          if (sender == _connectedUserId) return;
          final rawText = e.message is nc.TextMessage ? ((e.message as nc.TextMessage).text ?? '') : '';
          if (rawText.startsWith('[React:')) return;

          final lifecycle = WidgetsBinding.instance.lifecycleState;
          final viewingNow = cid == activeChannelId &&
              (lifecycle == null || lifecycle == AppLifecycleState.resumed);
          if (viewingNow) return;

          _channelUnreads[cid] = (_channelUnreads[cid] ?? 0) + 1;
          notifyListeners();

          final meta = _channelMeta[cid];
          if (meta == null) {
            unawaited(connectGlobalChat(forceMetaRefresh: true));
          }
          final title = meta?['title']?.isNotEmpty == true
              ? meta!['title']!
              : cid.startsWith('d')
                  ? 'New direct message'
                  : cid.startsWith('c')
                      ? 'Community message'
                      : 'Room message';
          final msgId = e.message.messageId ?? DateTime.now().microsecondsSinceEpoch.toString();
          final preview = _previewText(e.message);
          unawaited(
            addNotification(
              title: title,
              body: preview,
              type: NotificationType.chatMessage,
              peerId: meta != null && meta['kind'] == 'dm' ? meta['id'] : null,
              peerName: title,
              showSystemNotification: e.offline != true,
              eventId: 'chat:$cid:$msgId',
            ),
          );
        },
      ),
    );

    if (isConnectedAs(userId)) {
      return;
    }

    if (_globalConnected && _connectedUserId.isNotEmpty && _connectedUserId != userId) {
      await nc.NCEngine.disconnect();
      _globalConnected = false;
      _connectedUserId = '';
    }

    final ready = Completer<void>();
    await nc.NCEngine.connect(
      nc.ConnectParams(token: token, timeout: 15),
      (id, error) {
        if (ready.isCompleted) return;
        if (id == userId && (error?.code ?? 0) == 0) {
          ready.complete();
        } else {
          ready.completeError(StateError('Chat connect failed (${error?.code})'));
        }
      },
    );
    await ready.future.timeout(const Duration(seconds: 16));
    _globalConnected = true;
    _connectedUserId = userId;
    unawaited(refreshChannelUnreadCounts());
  }

  Future<void> connectGlobalChat({bool forceMetaRefresh = false}) {
    final now = DateTime.now();
    if (_connectingGlobal != null) return _connectingGlobal!;
    if (!forceMetaRefresh &&
        _globalConnected &&
        now.difference(_lastMetaRefresh).inSeconds < 45) {
      return refreshChannelUnreadCounts();
    }
    final future = () async {
      try {
        _lastMetaRefresh = DateTime.now();
        final session = await ApexApiClient.inboxSession();
        if (session['token'] == null || session['userId'] == null) return;
        _registerChannels(session['channels'] as List?);
        await ensureConnected(session);
      } catch (_) {
        // Offline or unauthenticated state retries on next cycle.
      } finally {
        _connectingGlobal = null;
      }
    }();
    _connectingGlobal = future;
    return future;
  }

  Future<void> markChannelRead(String channelId) async {
    if (channelId.isEmpty) return;
    var changed = false;
    if (_channelUnreads.remove(channelId) != null) {
      changed = true;
    }
    for (final n in _notifications) {
      if (!n.isRead && n.id.startsWith('chat:$channelId:')) {
        n.isRead = true;
        changed = true;
      }
    }
    if (changed) {
      notifyListeners();
      unawaited(_persist());
    }
    if (_globalConnected && nc.NCEngine.isInitialized) {
      try {
        await nc.GroupChannel(channelId).clearUnreadCount((_) {});
      } catch (_) {}
    }
  }

  Future<void> resetForSignOut() async {
    _channelUnreads.clear();
    _channelMeta.clear();
    _targetToChannel.clear();
    _globalConnected = false;
    _connectedUserId = '';
    activeChannelId = null;
    if (nc.NCEngine.isInitialized) {
      nc.NCEngine.removeMessageHandler('apex.global');
      await nc.NCEngine.disconnect();
    }
    notifyListeners();
  }

  Future<void> addNotification({
    required String title,
    required String body,
    required NotificationType type,
    String? peerId,
    String? peerName,
    bool showSystemNotification = true,
    String? eventId,
  }) async {
    final cutoff = DateTime.now().subtract(const Duration(minutes: 5));
    final exists = _notifications.any((notification) {
      if (eventId != null) return notification.id == eventId;
      return notification.title == title &&
          notification.body == body &&
          notification.timestamp.isAfter(cutoff);
    });
    if (exists) return;

    final notif = ApexNotification(
      id: eventId ?? DateTime.now().microsecondsSinceEpoch.toString(),
      title: title,
      body: body,
      type: type,
      timestamp: DateTime.now(),
      peerId: peerId,
      peerName: peerName,
      isRead: false,
    );

    _notifications.insert(0, notif);
    if (_notifications.length > 50) _notifications.removeLast();
    notifyListeners();
    _persist();

    if (showSystemNotification) {
      try {
        await _channel.invokeMethod('showNotification', {
          'title': title,
          'body': body,
          'id': notif.id.hashCode,
        });
      } catch (_) {}
    }
  }

  void notifyContactRequest({
    required String peerId,
    required String peerName,
    String? requestId,
  }) {
    addNotification(
      title: 'New Chat Request',
      body:
          '$peerName sent you a chat request. Tap to accept and start messaging.',
      type: NotificationType.contactRequest,
      eventId: requestId == null ? null : 'contact:$requestId',
      peerId: peerId,
      peerName: peerName,
      showSystemNotification: true,
    );
  }

  void markAllAsRead() {
    for (final n in _notifications) {
      n.isRead = true;
    }
    notifyListeners();
    _persist();
  }

  void markAsRead(String id) {
    final idx = _notifications.indexWhere((n) => n.id == id);
    if (idx != -1) {
      _notifications[idx].isRead = true;
      notifyListeners();
      _persist();
    }
  }

  void removeNotification(String id) {
    _notifications.removeWhere((n) => n.id == id);
    notifyListeners();
    _persist();
  }

  Future<void> _persist() async {
    try {
      final list = _notifications.map((n) => n.toJson()).toList();
      await LocalVault.save('apex_notifications', list);
    } catch (_) {}
  }
}
