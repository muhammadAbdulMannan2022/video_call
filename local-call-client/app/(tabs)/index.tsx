import React, { useEffect, useRef, useState, useCallback } from "react";
import {
  View,
  Text,
  TextInput,
  StyleSheet,
  SafeAreaView,
  TouchableOpacity,
  AppState,
  Alert,
  Platform,
} from "react-native";
import {
  RTCPeerConnection,
  RTCSessionDescription,
  RTCIceCandidate,
  RTCView,
  mediaDevices,
  MediaStream,
} from "react-native-webrtc";
import * as KeepAwake from "expo-keep-awake";
import * as Notifications from "expo-notifications";
import Constants from "expo-constants";
import AsyncStorage from "@react-native-async-storage/async-storage";

const SIGNALING_URL = "ws://10.10.13.30:8080";
const PERSISTENT_ID_KEY = "persistent_user_id";

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

export default function App() {
  const [userId, setUserId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [isCalling, setIsCalling] = useState(false);
  const [incomingCall, setIncomingCall] = useState<{
    from: string;
    sdp: any;
  } | null>(null);
  const [callKey, setCallKey] = useState(0);
  const [isAppInForeground, setIsAppInForeground] = useState(true);

  const ws = useRef<WebSocket | null>(null);
  const pc = useRef<RTCPeerConnection | null>(null);
  const callerId = useRef<string | null>(null);
  const incomingCallRef = useRef<{ from: string; sdp: any } | null>(null);
  const persistentId = useRef<string | null>(null);

  // === PERSISTENT ID ===
  const loadPersistentId = async (): Promise<string | null> => {
    const saved = await AsyncStorage.getItem(PERSISTENT_ID_KEY);
    if (saved) {
      persistentId.current = saved;
      setUserId(saved);
      return saved;
    }
    return null;
  };

  const savePersistentId = async (id: string) => {
    await AsyncStorage.setItem(PERSISTENT_ID_KEY, id);
    persistentId.current = id;
    setUserId(id);
  };

  // === SAFE ALERT ===
  const showAlert = useCallback(
    (title: string, message: string, buttons?: any[]) => {
      if (isAppInForeground) {
        Alert.alert(title, message, buttons);
      }
    },
    [isAppInForeground]
  );

  // === KEEP AWAKE ===
  const activateKeepAwake = () => {
    if (isAppInForeground) KeepAwake.activateKeepAwake();
  };
  const deactivateKeepAwake = () => KeepAwake.deactivateKeepAwake();

  // === WEBSOCKET ===
  const connectWebSocket = async () => {
    if (ws.current) ws.current.close();
    ws.current = new WebSocket(SIGNALING_URL);

    ws.current.onopen = async () => {
      console.log("WS Connected - Registering...");
      const savedId = await loadPersistentId();
      ws.current?.send(
        JSON.stringify({ type: "REGISTER", id: savedId || undefined })
      );
    };

    ws.current.onmessage = async (event) => {
      const data = JSON.parse(event.data);
      if (!pc.current && data.type !== "WELCOME") return;

      switch (data.type) {
        case "WELCOME":
          if (!persistentId.current || data.id !== persistentId.current) {
            await savePersistentId(data.id);
          }
          setupRTC();
          break;

        case "INCOMING_CALL":
          if (!isCalling && !remoteStream && data.from && data.sdp) {
            const callData = { from: data.from, sdp: data.sdp };
            callerId.current = data.from;
            incomingCallRef.current = callData;
            setIncomingCall(callData);

            await Notifications.scheduleNotificationAsync({
              content: {
                title: "Incoming Video Call",
                body: `From: ${data.from}`,
                data: { type: "INCOMING_CALL", from: data.from, sdp: data.sdp },
              },
              trigger: null,
            });

            if (isAppInForeground) {
              showAlert("Incoming Call", `From: ${data.from}`, [
                { text: "Reject", onPress: rejectCall },
                { text: "Accept", onPress: acceptCall },
              ]);
            }
          }
          break;

        case "CALL_ACCEPTED":
          try {
            await pc.current!.setRemoteDescription(
              new RTCSessionDescription(data.sdp)
            );
            setIsCalling(false);
          } catch (e) {
            console.error("CALL_ACCEPTED error:", e);
          }
          break;

        case "ICE_CANDIDATE":
          if (data.candidate) {
            try {
              await pc.current!.addIceCandidate(
                new RTCIceCandidate(data.candidate)
              );
            } catch (e) {
              console.warn("ICE error:", e);
            }
          }
          break;
      }
    };

    ws.current.onclose = () => setTimeout(connectWebSocket, 3000);
  };

  // === SETUP RTC ===
  const setupRTC = async () => {
    if (pc.current) pc.current.close();
    pc.current = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" },
      ],
    });

    try {
      const stream = await mediaDevices.getUserMedia({
        video: { width: 1280, height: 720 },
        audio: true,
      });
      setLocalStream(stream);
      stream.getTracks().forEach((t) => pc.current?.addTrack(t, stream));
    } catch (err) {
      console.warn("Camera/mic denied");
    }

    pc.current.ontrack = (e) => {
      setRemoteStream(e.streams[0]);
      setCallKey((k) => k + 1);
    };

    pc.current.onicecandidate = (e) => {
      if (e.candidate && (targetId || callerId.current)) {
        ws.current?.send(
          JSON.stringify({
            type: "ICE_CANDIDATE",
            target: targetId || callerId.current,
            candidate: e.candidate,
          })
        );
      }
    };
  };

  // === CALL / ACCEPT / END ===
  const callUser = async () => {
    if (!targetId) return showAlert("Error", "Enter ID");
    setIsCalling(true);
    activateKeepAwake();
    try {
      const offer = await pc.current!.createOffer();
      await pc.current!.setLocalDescription(offer);
      ws.current?.send(
        JSON.stringify({
          type: "CALL_USER",
          from: userId,
          target: targetId,
          sdp: offer,
        })
      );
    } catch (err) {
      setIsCalling(false);
      deactivateKeepAwake();
    }
  };

  const acceptCall = async () => {
    const callData = incomingCallRef.current;
    if (!pc.current || !callData)
      return showAlert("Error", "Call data missing");
    activateKeepAwake();

    try {
      await pc.current.setRemoteDescription(
        new RTCSessionDescription(callData.sdp)
      );
      const answer = await pc.current.createAnswer();
      await pc.current.setLocalDescription(answer);
      ws.current?.send(
        JSON.stringify({
          type: "ANSWER_CALL",
          target: callData.from,
          sdp: answer,
        })
      );

      setTargetId(callData.from);
      setIsCalling(false);
      setIncomingCall(null);
      incomingCallRef.current = null;
      setCallKey((k) => k + 1);
    } catch (err) {
      deactivateKeepAwake();
    }
  };

  const rejectCall = () => {
    setIncomingCall(null);
    incomingCallRef.current = null;
  };

  const endCall = () => {
    pc.current?.close();
    pc.current = null;
    setRemoteStream(null);
    setLocalStream(null);
    setIsCalling(false);
    setIncomingCall(null);
    incomingCallRef.current = null;
    setTargetId("");
    setCallKey((k) => k + 1);
    deactivateKeepAwake();
    setupRTC();
  };

  // === NOTIFICATION LISTENER ===
  useEffect(() => {
    const listener = Notifications.addNotificationResponseReceivedListener(
      (response) => {
        const data = response.notification.request.content.data;
        if (data.type === "INCOMING_CALL") {
          const callData = { from: data.from, sdp: data.sdp };
          incomingCallRef.current = callData;
          setIncomingCall(callData);
          callerId.current = data.from;

          if (isAppInForeground) {
            showAlert("Incoming Call", `From: ${data.from}`, [
              { text: "Reject", onPress: rejectCall },
              { text: "Accept", onPress: acceptCall },
            ]);
          }
        }
      }
    );

    return () => listener.remove(); // ✅ fixed
  }, [isAppInForeground, showAlert]);

  // === APP STATE TRACKING ===
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      const inForeground = state === "active";
      setIsAppInForeground(inForeground);
      if (inForeground && (remoteStream || isCalling)) activateKeepAwake();
      else if (!inForeground) deactivateKeepAwake();
    });
    return () => sub.remove();
  }, [remoteStream, isCalling]);

  // === INITIAL SETUP ===
  useEffect(() => {
    registerForPushNotifications();
    connectWebSocket();
    return () => {
      ws.current?.close();
      pc.current?.close();
      deactivateKeepAwake();
    };
  }, []);

  const registerForPushNotifications = async () => {
    const { status } = await Notifications.requestPermissionsAsync();
    if (status !== "granted") return;

    const projectId =
      Constants.expoConfig?.extra?.eas?.projectId ??
      Constants.easConfig?.projectId;
    if (projectId) {
      const token = (await Notifications.getExpoPushTokenAsync({ projectId }))
        .data;
      console.log("Push Token:", token);
    }
  };

  return (
    <SafeAreaView style={styles.container}>
      <Text style={styles.header}>Video Call</Text>

      {userId ? (
        <Text style={styles.id}>ID: {userId}</Text>
      ) : (
        <Text style={styles.loadingText}>Connecting...</Text>
      )}

      {!remoteStream && !isCalling && !incomingCall && (
        <>
          <TextInput
            placeholder="Target ID"
            value={targetId}
            onChangeText={setTargetId}
            style={styles.input}
            placeholderTextColor="#aaa"
          />
          <TouchableOpacity style={styles.callBtn} onPress={callUser}>
            <Text style={styles.btnText}>Call</Text>
          </TouchableOpacity>
        </>
      )}

      {isCalling && (
        <View style={styles.statusBox}>
          <Text style={styles.statusText}>Calling {targetId}...</Text>
          <TouchableOpacity style={styles.endBtn} onPress={endCall}>
            <Text style={styles.btnText}>End</Text>
          </TouchableOpacity>
        </View>
      )}

      {remoteStream && (
        <View style={styles.statusBox}>
          <Text style={styles.statusText}>Connected</Text>
          <TouchableOpacity style={styles.endBtn} onPress={endCall}>
            <Text style={styles.btnText}>End Call</Text>
          </TouchableOpacity>
        </View>
      )}

      <View style={styles.videoContainer}>
        <View style={styles.videoBox}>
          {localStream ? (
            <RTCView
              key={`local-${callKey}`}
              streamURL={localStream.toURL()}
              style={styles.video}
              mirror
            />
          ) : (
            <View style={styles.placeholder}>
              <Text>Camera...</Text>
            </View>
          )}
          <Text style={styles.label}>You</Text>
        </View>

        <View style={styles.videoBox}>
          {remoteStream ? (
            <RTCView
              key={`remote-${callKey}`}
              streamURL={remoteStream.toURL()}
              style={styles.video}
            />
          ) : (
            <View style={styles.placeholder}>
              <Text>Waiting...</Text>
            </View>
          )}
          <Text style={styles.label}>Remote</Text>
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#000", padding: 20 },
  header: {
    fontSize: 28,
    color: "#0f0",
    fontWeight: "bold",
    textAlign: "center",
    marginBottom: 10,
  },
  id: { color: "#fff", textAlign: "center", marginBottom: 20, fontSize: 16 },
  loadingText: {
    color: "#0f0",
    textAlign: "center",
    marginBottom: 20,
    fontSize: 16,
  },
  input: {
    backgroundColor: "#222",
    color: "#fff",
    padding: 14,
    borderRadius: 12,
    marginBottom: 20,
    fontSize: 16,
    borderWidth: 1,
    borderColor: "#444",
  },
  callBtn: {
    backgroundColor: "#08f",
    padding: 16,
    borderRadius: 12,
    alignItems: "center",
  },
  statusBox: { alignItems: "center", marginVertical: 20 },
  statusText: { color: "#0f0", fontSize: 18, marginBottom: 10 },
  endBtn: {
    backgroundColor: "#f44",
    paddingHorizontal: 30,
    paddingVertical: 12,
    borderRadius: 10,
  },
  btnText: { color: "#fff", fontWeight: "bold", fontSize: 16 },
  videoContainer: {
    flexDirection: "row",
    justifyContent: "space-around",
    marginTop: 20,
  },
  videoBox: { alignItems: "center" },
  video: {
    width: 150,
    height: 200,
    borderRadius: 16,
    backgroundColor: "#000",
    borderWidth: 3,
    borderColor: "#0f0",
    overflow: "hidden",
  },
  placeholder: {
    width: 150,
    height: 200,
    backgroundColor: "#222",
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 16,
    borderWidth: 3,
    borderColor: "#0f0",
  },
  label: { color: "#aaa", marginTop: 8, fontSize: 14 },
});
