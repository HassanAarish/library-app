/**
 * Push notifications: registering the phone, sign-out, and opening a tapped
 * push (lib/push.native.js, lib/pushDevice.js, hooks/usePushNotifications.js).
 */
import { act, renderHook } from "@testing-library/react-native";
import * as push from "./push.native";
import { pushDevice } from "./pushDevice";
import { usePushNotifications } from "@/hooks/usePushNotifications";

// --- expo-notifications and expo-constants stand-ins

const mockN = {
  granted: false,
  canAskAgain: true,
  answer: true,
  calls: [],
  listener: null,
  launch: null,
};

jest.mock("expo-notifications", () => ({
  AndroidImportance: { HIGH: 4 },
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async (id) => {
    mockN.calls.push(`channel:${id}`);
  }),
  getPermissionsAsync: jest.fn(async () => {
    mockN.calls.push("check");
    return { granted: mockN.granted, canAskAgain: mockN.canAskAgain };
  }),
  requestPermissionsAsync: jest.fn(async () => {
    mockN.calls.push("ask");
    mockN.granted = mockN.answer;
    return { granted: mockN.answer };
  }),
  getExpoPushTokenAsync: jest.fn(async ({ projectId }) => {
    mockN.calls.push(`token:${projectId}`);
    return { data: "ExponentPushToken[abcdefghijklmnop]" };
  }),
  getLastNotificationResponse: jest.fn(() => mockN.launch),
  clearLastNotificationResponse: jest.fn(() => {
    mockN.launch = null;
  }),
  addNotificationResponseReceivedListener: jest.fn((fn) => {
    mockN.listener = fn;
    return { remove: () => (mockN.listener = null) };
  }),
}));

jest.mock("expo-constants", () => ({
  __esModule: true,
  default: {
    executionEnvironment: "standalone",
    expoConfig: { extra: { eas: { projectId: "proj-1" } } },
  },
}));
const mockConstants = require("expo-constants").default;

// --- app stand-ins

const mockApi = { register: [], unregister: [], read: [] };
jest.mock("@/lib/api", () => ({
  notifications: {
    registerDevice: jest.fn(async (body) => mockApi.register.push(body)),
    unregisterDevice: jest.fn(async (token) => mockApi.unregister.push(token)),
    markRead: jest.fn(async (ids) => mockApi.read.push(...ids)),
  },
}));

let mockAuth;
jest.mock("@/context/AuthContext", () => ({ useAuth: () => mockAuth }));

jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
const mockRouter = require("expo-router").router;

jest.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));

const tap = (data) => ({ notification: { request: { content: { data } } } });
const flush = () => act(async () => {});

beforeEach(() => {
  Object.assign(mockN, {
    granted: false,
    canAskAgain: true,
    answer: true,
    calls: [],
    launch: null,
  });
  pushDevice.forget(); // no phone left registered by an earlier test
  mockApi.register = [];
  mockApi.unregister = [];
  mockApi.read = [];
  mockRouter.push.mockClear();
  mockConstants.executionEnvironment = "standalone";
  mockAuth = {
    status: "authenticated",
    isAuthenticated: true,
    user: { _id: "u1" },
    preferences: { notifications: { push: true } },
  };
});

describe("getting the phone's push token", () => {
  test("asks once, then gets the token for this project", async () => {
    const device = await push.getPushToken({ ask: true });
    expect(device).toEqual({ token: "ExponentPushToken[abcdefghijklmnop]", platform: "ios" });
    expect(mockN.calls).toEqual(["check", "ask", "token:proj-1"]);
  });

  test("nothing in Expo Go (push needs a development build)", async () => {
    mockConstants.executionEnvironment = "storeClient";
    // push.native.js reads Constants once when it loads: load a fresh copy.
    let expoGo;
    jest.isolateModules(() => {
      expoGo = require("./push.native");
    });
    expect(expoGo.pushSupported).toBe(false);
    expect(await expoGo.getPushToken()).toBeNull();
    expect(mockN.calls).toEqual([]);
  });

  test("no token when the reader says no, and no asking twice", async () => {
    mockN.answer = false;
    expect(await push.getPushToken()).toBeNull();

    mockN.calls = [];
    mockN.canAskAgain = false;
    expect(await push.getPushToken()).toBeNull();
    expect(mockN.calls).toEqual(["check"]);
  });
});

describe("registering with the backend", () => {
  test("a signed-in reader's phone is registered", async () => {
    await renderHook(() => usePushNotifications());
    await flush();
    expect(mockApi.register).toEqual([
      { token: "ExponentPushToken[abcdefghijklmnop]", platform: "ios" },
    ]);
  });

  test("not when the reader turned push off, or for guests", async () => {
    mockAuth.preferences = { notifications: { push: false } };
    await renderHook(() => usePushNotifications());
    await flush();

    mockAuth = { status: "guest", isAuthenticated: false, user: null, preferences: null };
    await renderHook(() => usePushNotifications());
    await flush();

    expect(mockApi.register).toEqual([]);
    expect(mockN.calls).not.toContain("ask");
  });

  test("signing out while the phone is still registering removes it too", async () => {
    const { notifications } = require("@/lib/api");
    let finish;
    notifications.registerDevice.mockImplementationOnce(
      (body) =>
        new Promise((resolve) => {
          finish = () => resolve(mockApi.register.push(body));
        }),
    );
    const registering = pushDevice.register({
      token: "ExponentPushToken[slowslowslow]",
      platform: "ios",
    });
    const signingOut = pushDevice.unregister();
    finish();
    await Promise.all([registering, signingOut]);
    expect(mockApi.unregister).toEqual(["ExponentPushToken[slowslowslow]"]);
  });

  test("sign-out removes the phone once, even if it signs out twice", async () => {
    await pushDevice.register({ token: "ExponentPushToken[abcdefghijklmnop]", platform: "ios" });
    await Promise.all([pushDevice.unregister(), pushDevice.unregister()]);
    expect(mockApi.unregister).toEqual(["ExponentPushToken[abcdefghijklmnop]"]);
  });

  /** Make the next registration wait until the test lets it finish. */
  const slowRegistration = () => {
    const { notifications } = require("@/lib/api");
    const gate = {};
    notifications.registerDevice.mockImplementationOnce(
      (body) =>
        new Promise((resolve) => {
          gate.finish = () => resolve(mockApi.register.push(body));
        }),
    );
    return gate;
  };

  test("a removal that gave up is never sent later (it would use the next reader's session)", async () => {
    jest.useFakeTimers();
    try {
      const gate = slowRegistration();
      const registering = pushDevice.register({
        token: "ExponentPushToken[late]",
        platform: "ios",
      });
      const signingOut = pushDevice.unregister();
      await act(async () => jest.advanceTimersByTime(3000));
      await signingOut; // sign-out didn't hang

      gate.finish(); // the registration lands after sign-out gave up
      await registering;
      await act(async () => {});
      expect(mockApi.unregister).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a closed account's registration still on its way isn't removed by the next sign-out", async () => {
    const gate = slowRegistration();
    const registering = pushDevice.register({
      token: "ExponentPushToken[closed]",
      platform: "ios",
    });
    pushDevice.forget(); // account closed: the server already removed the phone
    gate.finish();
    await registering;
    await pushDevice.unregister();
    expect(mockApi.unregister).toEqual([]);
  });

  test("two registrations on their way are both removed at sign-out", async () => {
    const first = slowRegistration();
    const a = pushDevice.register({ token: "ExponentPushToken[aaaa]", platform: "ios" });
    const second = slowRegistration();
    const b = pushDevice.register({ token: "ExponentPushToken[bbbb]", platform: "ios" });
    const signingOut = pushDevice.unregister();
    first.finish();
    second.finish();
    await Promise.all([a, b, signingOut]);
    expect([...mockApi.unregister].sort()).toEqual([
      "ExponentPushToken[aaaa]",
      "ExponentPushToken[bbbb]",
    ]);
  });
});

describe("tapping a push", () => {
  const payment = {
    notificationId: "n1",
    type: "payment.approved",
    data: { rentalId: "r1" },
  };

  test("marks it read and opens the matching screen", async () => {
    await renderHook(() => usePushNotifications());
    await act(async () => mockN.listener(tap(payment)));
    expect(mockApi.read).toEqual(["n1"]);
    expect(mockRouter.push).toHaveBeenCalledWith("/library");
  });

  test("a request push opens that request", async () => {
    await renderHook(() => usePushNotifications());
    await act(async () =>
      mockN.listener(
        tap({ notificationId: "n2", type: "book_request.updated", data: { requestId: "q1" } }),
      ),
    );
    expect(mockRouter.push).toHaveBeenCalledWith("/requests/q1");
  });

  test("a tap that launched the app waits for the saved session, then opens", async () => {
    mockN.launch = tap(payment);
    mockAuth = { ...mockAuth, status: "loading", isAuthenticated: false };
    const view = await renderHook(() => usePushNotifications());
    expect(mockRouter.push).not.toHaveBeenCalled();

    mockAuth = { ...mockAuth, status: "authenticated", isAuthenticated: true };
    await view.rerender();
    await flush();
    expect(mockRouter.push).toHaveBeenCalledWith("/library");
    expect(mockRouter.push).toHaveBeenCalledTimes(1);
  });
});
