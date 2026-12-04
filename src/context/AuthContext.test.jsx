import { render, screen, waitFor } from "@testing-library/react-native";
import { Text } from "react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { user as userApi } from "@/lib/api";
import { pushDevice } from "@/lib/pushDevice";
import { readingPosition } from "@/lib/readingPosition";
import { clearSocialSessions } from "@/lib/socialAuth";
import { setUnauthorizedHandler } from "@/lib/http";
import { tokenStore } from "@/lib/tokenStore";
import { AuthProvider, useAuth } from "./AuthContext";

jest.mock("@/lib/api", () => ({ user: { profile: jest.fn() } }));
jest.mock("@/lib/tokenStore", () => ({
  tokenStore: { load: jest.fn(async () => "saved-token"), set: jest.fn(async () => {}) },
}));
jest.mock("@/lib/pushDevice", () => ({
  pushDevice: { forget: jest.fn(), unregister: jest.fn(async () => {}) },
}));
jest.mock("@/lib/readingPosition", () => ({ readingPosition: { clearAll: jest.fn() } }));
jest.mock("@/lib/socialAuth", () => ({ clearSocialSessions: jest.fn() }));
jest.mock("@/lib/http", () => ({ setUnauthorizedHandler: jest.fn() }));

const Status = () => <Text>{useAuth().status}</Text>;

/** Renders the provider; resolves to its query client (with `clear` spied on). */
const renderAuth = async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: 0 }, mutations: { gcTime: 0 } },
  });
  jest.spyOn(client, "clear");
  await render(
    <QueryClientProvider client={client}>
      <AuthProvider>
        <Status />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return client;
};

beforeEach(() => jest.clearAllMocks());

describe("a saved session the server has ended (401 at start-up)", () => {
  test("clears this reader's data from the phone, like signing out", async () => {
    userApi.profile.mockRejectedValue(Object.assign(new Error("expired"), { status: 401 }));
    const client = await renderAuth();
    await waitFor(() => expect(screen.getByText("guest")).toBeTruthy());

    expect(client.clear).toHaveBeenCalled();
    expect(tokenStore.set).toHaveBeenCalledWith(null);
    expect(readingPosition.clearAll).toHaveBeenCalled();
    expect(clearSocialSessions).toHaveBeenCalled();
    // The server has already refused the token; the app can't unregister.
    expect(pushDevice.forget).toHaveBeenCalled();
  });

  test.each([
    ["403 (blocked)", 403],
    ["404 (account deleted)", 404],
  ])("a %s signs out and clears cached data", async (_, status) => {
    userApi.profile.mockRejectedValue(Object.assign(new Error("refused"), { status }));
    const client = await renderAuth();
    await waitFor(() => expect(screen.getByText("guest")).toBeTruthy());
    expect(tokenStore.set).toHaveBeenCalledWith(null);
    expect(readingPosition.clearAll).toHaveBeenCalled();
    expect(client.clear).toHaveBeenCalled();
  });

  test("a 401 that also reaches the sign-out handler clears once", async () => {
    userApi.profile.mockImplementation(async () => {
      // http.js calls the 401 handler before the request rejects.
      setUnauthorizedHandler.mock.calls.at(-1)[0]();
      throw Object.assign(new Error("expired"), { status: 401 });
    });
    await renderAuth();
    await waitFor(() => expect(screen.getByText("guest")).toBeTruthy());
    expect(tokenStore.set).toHaveBeenCalledTimes(1);
    expect(readingPosition.clearAll).toHaveBeenCalledTimes(1);
    expect(pushDevice.unregister).not.toHaveBeenCalled();
  });

  test("a network error keeps everything (offline, with a retry)", async () => {
    userApi.profile.mockRejectedValue(Object.assign(new Error("offline"), { status: 0 }));
    await renderAuth();
    await waitFor(() => expect(screen.getByText("offline")).toBeTruthy());

    expect(tokenStore.set).not.toHaveBeenCalled();
    expect(readingPosition.clearAll).not.toHaveBeenCalled();
  });
});
