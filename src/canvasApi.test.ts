import { CanvasApi, stringifyQueryParameters } from "./canvasApi";
import {
  MockAgent,
  setGlobalDispatcher,
  getGlobalDispatcher,
  Dispatcher,
  Interceptable,
} from "undici";
import { createServer } from "node:http";
import { CanvasApiResponseError } from "./canvasApiError";

describe("queryParameters", () => {
  it("should parse primitives parameters correctly", () => {
    const input = { page: 1, id: "2" };
    const expected = "?page=1&id=2";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should work with empty objects", () => {
    const input = {};
    const expected = "";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should work with one parameter", () => {
    const input = { id: 3 };
    const expected = "?id=3";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should parse array parameters correctly", () => {
    const input = { role: [3, 10] };
    const expected = "?role[]=3&role[]=10";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should work with arrays mixing numbers and strings", () => {
    const input = { role: [3, "10"] };
    const expected = "?role[]=3&role[]=10";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("emtpy arrays should be ignored", () => {
    const input = { role: [] };
    const expected = "";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should not let values inject extra parameters", () => {
    const input = { search_term: "foo&as_user_id=2" };
    const expected = "?search_term=foo%26as_user_id%3D2";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should not let array values inject extra parameters", () => {
    const input = { role: ["3&as_user_id=2", 10] };
    const expected = "?role[]=3%26as_user_id%3D2&role[]=10";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should not let keys inject extra parameters", () => {
    const input = { "a=1&as_user_id": 2 };
    const expected = "?a%3D1%26as_user_id=2";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should encode semicolons", () => {
    const input = { q: "a;as_user_id=2#b" };
    const expected = "?q=a%3Bas_user_id%3D2%23b";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should encode fragment, percent and space characters", () => {
    const input = { q: "a#b%20 c" };
    const expected = "?q=a%23b%2520%20c";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should round-trip special characters as a single parameter", () => {
    const value = "foo&as_user_id=2#åäö+";
    const query = stringifyQueryParameters({ search_term: value });
    const parsed = new URLSearchParams(query);
    expect([...parsed.entries()]).toEqual([["search_term", value]]);
  });

  it("should replace lone surrogates instead of throwing", () => {
    const input = { "\uD800": 1, q: "a\uD83D", role: ["\uDC00"] };
    const expected = "?%EF%BF%BD=1&q=a%EF%BF%BD&role[]=%EF%BF%BD";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should keep valid surrogate pairs", () => {
    const input = { q: "😀" };
    const expected = "?q=%F0%9F%98%80";
    expect(stringifyQueryParameters(input)).toEqual(expected);
  });

  it("should ignore inherited properties", () => {
    const input = Object.create({ as_user_id: 2 });
    input.q = "x";
    expect(stringifyQueryParameters(input)).toEqual("?q=x");
  });
});

describe("listItems", () => {
  let defaultAgent: Dispatcher;

  beforeAll(() => {
    const mockAgent = new MockAgent();
    defaultAgent = getGlobalDispatcher();
    setGlobalDispatcher(mockAgent);

    const mockPool = mockAgent.get("https://canvas.local");
    mockPool
      .intercept({ path: "/courses/page1", method: "GET" })
      .reply(200, [1, 2, 3], {
        headers: {
          link: '<https://canvas.local/courses/page2>; rel="next"',
        },
      });

    mockPool
      .intercept({ path: "/courses/page2", method: "GET" })
      .reply(200, [4, 5]);

    mockPool
      .intercept({ path: "/rare-header", method: "GET" })
      .reply(200, [1], {
        headers: {
          link: '<https://canvas.local/courses/page2>; rel="blah"',
        },
      });

    mockPool
      .intercept({
        path: "/assignments/page1",
        method: "GET",
        query: { arg: 1 },
      })
      .reply(200, [1, 2, 3], {
        headers: {
          link: '<https://canvas.local/assignments/page2?other=2>; rel="next"',
        },
      });

    mockPool
      .intercept({
        path: "/assignments/page2",
        method: "GET",
        query: { other: 2 },
      })
      .reply(200, [4, 5]);
  });

  afterAll(() => {
    setGlobalDispatcher(defaultAgent);
  });

  it("returns correct iterable", async () => {
    const canvas = new CanvasApi("https://canvas.local/", "");
    const output = await canvas.listItems("courses/page1").toArray();

    expect(output).toEqual([1, 2, 3, 4, 5]);
  });

  it("ignores link headers that are not 'rel=next'", async () => {
    const canvas = new CanvasApi("https://canvas.local/", "");
    const output = await canvas.listItems("rare-header").toArray();

    expect(output).toEqual([1]);
  });

  it("uses the URL in header in an opaque way", async () => {
    const canvas = new CanvasApi("https://canvas.local/", "");
    const output = await canvas
      .listItems("assignments/page1", { arg: 1 })
      .toArray();

    expect(output).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("`get` can parse JSON response", () => {
  beforeAll(() => {
    const mockAgent = new MockAgent();
    setGlobalDispatcher(mockAgent);

    const mockPool = mockAgent.get("https://canvas.kth.se");
    mockPool
      .intercept({ path: "/example", method: "GET" })
      .reply(200, '{ "hello" : "world" }');

    mockPool
      .intercept({ path: "/example-text", method: "GET" })
      .reply(200, "This is not a { json");
  });

  it("Parsing a valid json", async () => {
    const canvas = new CanvasApi("https://canvas.kth.se/", "");
    const { json, text } = await canvas.get("example");

    expect({ json, text }).toMatchInlineSnapshot(`
      {
        "json": {
          "hello": "world",
        },
        "text": "{ "hello" : "world" }",
      }
    `);
  });

  it("Parsing an invalid json", async () => {
    const canvas = new CanvasApi("https://canvas.kth.se/", "");
    const { json, text } = await canvas.get("example-text");

    expect({ json, text }).toMatchInlineSnapshot(`
      {
        "json": undefined,
        "text": "This is not a { json",
      }
    `);
  });
});

describe("CanvasApiResponseError", () => {
  beforeAll(() => {
    const mockAgent = new MockAgent();
    setGlobalDispatcher(mockAgent);

    const mockPool = mockAgent.get("https://canvas.local");

    mockPool
      .intercept({ path: "/errored", method: "GET" })
      .reply(400, '{"message": "Missing parameters"}');

    mockPool
      .intercept({ path: "/errored", method: "POST" })
      .reply(405, '{ "message": "Method not allowed" }');

    mockPool
      .intercept({ path: "/errored", method: "PUT" })
      .reply(418, "I am a teapot and invalid JSON )");
  });

  it("errored GET request", async () => {
    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.get("errored").catch((e) => e);

    expect(error?.stack).toMatch(/canvasApi\.test\.ts/g);
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(error?.response).toMatchInlineSnapshot(`
      CanvasApiResponse {
        "body": {
          "message": "Missing parameters",
        },
        "headers": {},
        "json": {
          "message": "Missing parameters",
        },
        "statusCode": 400,
        "text": "{"message": "Missing parameters"}",
      }
    `);
  });

  it("errored POST request with valid JSON", async () => {
    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.request("errored", "POST").catch((e) => e);

    expect(error?.stack).toMatch(/canvasApi\.test\.ts/g);
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(error?.response).toMatchInlineSnapshot(`
      CanvasApiResponse {
        "body": {
          "message": "Method not allowed",
        },
        "headers": {},
        "json": {
          "message": "Method not allowed",
        },
        "statusCode": 405,
        "text": "{ "message": "Method not allowed" }",
      }
    `);
  });

  it("errored PUT request with invalid JSON", async () => {
    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.request("errored", "PUT").catch((e) => e);

    expect(error?.stack).toMatch(/canvasApi\.test\.ts/g);
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(error?.response).toMatchInlineSnapshot(`
      CanvasApiResponse {
        "body": undefined,
        "headers": {},
        "json": undefined,
        "statusCode": 418,
        "text": "I am a teapot and invalid JSON )",
      }
    `);
  });
});

describe("method-level timeout", () => {
  let server: ReturnType<typeof createServer>;
  let timeout: ReturnType<typeof setTimeout>;

  // It is not possible to use undici mocks to mock timeouts
  beforeEach(() => {
    server = createServer((req, res) => {
      timeout = setTimeout(() => {
        res.end("hello");
      }, 1000);
    });
    server.listen(0);
  });

  afterEach(() => {
    clearTimeout(timeout);
    server.close();
  });

  it("times out before the response", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const port = (server.address() as any).port;
    const canvas = new CanvasApi(`http://0.0.0.0:${port}/`, "");
    const t1 = Date.now();
    const error = await canvas
      .get("timeout", {}, { timeout: 100 })
      .catch((e) => e);
    const t2 = Date.now();

    expect(error?.name).toEqual("CanvasApiTimeoutError");
    expect(error?.stack).toMatch(/canvasApi\.test\.ts/g);
    expect(t2 - t1).toBeLessThan(120);
  });

  it("overrides globally set timeout", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const port = (server.address() as any).port;
    const canvas = new CanvasApi(`http://0.0.0.0:${port}/`, "", {
      timeout: 1000000,
    });
    const t1 = Date.now();
    const error = await canvas
      .get("timeout", {}, { timeout: 100 })
      .catch((e) => e);
    const t2 = Date.now();

    expect(error?.name).toEqual("CanvasApiTimeoutError");
    expect(error?.stack).toMatch(/canvasApi\.test\.ts/g);
    expect(t2 - t1).toBeLessThan(120);
  });
});

describe("sisImport request body", () => {
  let server: ReturnType<typeof createServer>;
  let received: {
    method?: string;
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    body: Buffer;
  };

  // A real server, so the test sees the bytes that undici sends
  beforeEach(async () => {
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        received = {
          method: req.method,
          url: req.url,
          headers: req.headers,
          body: Buffer.concat(chunks),
        };
        res.setHeader("content-type", "application/json");
        res.end('{"id": 1}');
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve)
    );
  });

  afterEach(() => {
    server.close();
  });

  it("sends the attachment as multipart/form-data", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const port = (server.address() as any).port;
    const canvas = new CanvasApi(`http://127.0.0.1:${port}/api/v1/`, "", {
      disableThrottling: true,
    });
    const content = "user_id,login_id,status\nu1,åäö,active\n";
    const file = new File([content], "users.csv", { type: "text/csv" });

    const { statusCode, json } = await canvas.sisImport(file);

    expect(statusCode).toBe(200);
    expect(json).toEqual({ id: 1 });
    expect(received.method).toBe("POST");
    expect(received.url).toBe("/api/v1/accounts/1/sis_imports");

    const contentType = received.headers["content-type"];
    expect(contentType).toMatch(/^multipart\/form-data; boundary=.+/);

    // Parse the body the way a server would
    const form = await new Request("http://localhost", {
      method: "POST",
      headers: { "content-type": contentType as string },
      body: new Uint8Array(received.body),
    }).formData();

    expect([...form.keys()]).toEqual(["attachment"]);
    const attachment = form.get("attachment");
    expect(attachment).toBeInstanceOf(File);
    expect((attachment as File).name).toBe("users.csv");
    expect((attachment as File).type).toBe("text/csv");
    expect(await (attachment as File).text()).toBe(content);
  });
});

describe("Custom errors shouldn't include CanvasApi in stack trace", () => {
  let mockPool: Interceptable;

  beforeEach(() => {
    const mockAgent = new MockAgent();
    setGlobalDispatcher(mockAgent);

    mockPool = mockAgent.get("https://canvas.local");
  });

  it(".get CanvasApiResponseError", async () => {
    mockPool
      .intercept({ path: "/call-get", method: "GET" })
      .reply(400, '{"message": "400 error"}');

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.get("call-get").catch((e) => e);

    const stackRows = error.stack.split("\n");
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(stackRows[0]).toContain(`${error.name}: ${error.message}`);
    expect(stackRows[1]).toContain(__filename);
  });

  it(".listPages CanvasApiResponseError", async () => {
    mockPool
      .intercept({ path: "/call-list-pages", method: "GET" })
      .reply(400, '{"message": "400 error"}');

    const canvas = new CanvasApi("https://canvas.local/", "");
    let error = undefined;
    try {
      for await (const page of canvas.listPages("call-list-pages")) {
        // Do nothing, it should throw an error
        page;
      }
    } catch (e: unknown) {
      if (e instanceof CanvasApiResponseError) {
        error = e;
      }
    }

    const stackRows = error?.stack?.split("\n") ?? [];
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(stackRows[0]).toContain(`${error?.name}: ${error?.message}`);
    expect(stackRows[1]).toContain(__filename);
  });

  it(".listItems CanvasApiResponseError", async () => {
    mockPool
      .intercept({ path: "/call-list-items", method: "GET" })
      .reply(400, '{"message": "400 error"}');

    const canvas = new CanvasApi("https://canvas.local/", "");
    let error = undefined;
    try {
      for await (const page of canvas.listItems("call-list-items")) {
        // Do nothing, it should throw an error
        page;
      }
    } catch (e: unknown) {
      if (e instanceof CanvasApiResponseError) {
        error = e;
      }
    }

    const stackRows = error?.stack?.split("\n") ?? [];
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(stackRows[0]).toContain(`${error?.name}: ${error?.message}`);
    expect(stackRows[1]).toContain(__filename);
  });

  it(".request CanvasApiResponseError", async () => {
    mockPool
      .intercept({ path: "/call-request", method: "POST" })
      .reply(400, '{"message": "400 error"}');

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.request("call-request", "POST").catch((e) => e);

    const stackRows = error.stack.split("\n");
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(stackRows[0]).toContain(`${error.name}: ${error.message}`);
    expect(stackRows[1]).toContain(__filename);
  });

  it(".sisImport CanvasApiResponseError", async () => {
    mockPool
      .intercept({ path: "/accounts/1/sis_imports", method: "POST" })
      .reply(400, '{"message": "400 error"}');

    const fakeFile = new File([], "empty.txt", { type: "text/plain" });
    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.sisImport(fakeFile).catch((e) => e);

    const stackRows = error.stack.split("\n");
    expect(error?.name).toEqual("CanvasApiResponseError");
    expect(stackRows[0]).toContain(`${error.name}: ${error.message}`);
    expect(stackRows[1]).toContain(__filename);
  });

  it(".request CanvasApiRequestError with malformed request body", async () => {
    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas
      .request("call-request", "POST", 123n)
      .catch((e) => e); // Can't serialize BigInt

    const stackRows = error.stack.split("\n");
    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(stackRows[0]).toContain(`${error.name}: ${error.message}`);
    expect(stackRows[1]).toContain(__filename);
  });
});

describe("Query parameters in requests", () => {
  let defaultAgent: Dispatcher;
  let mockAgent: MockAgent;
  let mockPool: Interceptable;

  beforeEach(() => {
    defaultAgent = getGlobalDispatcher();
    mockAgent = new MockAgent();
    setGlobalDispatcher(mockAgent);
    mockPool = mockAgent.get("https://canvas.local");
  });

  afterEach(() => {
    setGlobalDispatcher(defaultAgent);
  });

  it("does not let values inject extra parameters", async () => {
    mockPool
      .intercept({
        path: "/courses?search_term=foo%26as_user_id%3D2",
        method: "GET",
      })
      .reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const { statusCode } = await canvas.get("courses", {
      search_term: "foo&as_user_id=2",
    });

    expect(statusCode).toEqual(200);
  });

  it("appends to a query string in the endpoint", async () => {
    mockPool
      .intercept({
        path: "/courses?per_page=10&search_term=a%26b",
        method: "GET",
      })
      .reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const { statusCode } = await canvas.get("courses?per_page=10", {
      search_term: "a&b",
    });

    expect(statusCode).toEqual(200);
  });

  it("appends arrays to a query string in the endpoint", async () => {
    mockPool
      .intercept({
        path: "/courses?include[]=a&role[]=3&role[]=6",
        method: "GET",
      })
      .reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const { statusCode } = await canvas.get("courses?include[]=a", {
      role: [3, 6],
    });

    expect(statusCode).toEqual(200);
  });

  it("sends the parameters when the endpoint has a fragment", async () => {
    mockPool
      .intercept({ path: "/courses?q=x", method: "GET" })
      .reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const { statusCode } = await canvas.get("courses#a", { q: "x" });

    expect(statusCode).toEqual(200);
  });

  it("keeps the query string in the endpoint without parameters", async () => {
    mockPool
      .intercept({ path: "/courses?per_page=10", method: "GET" })
      .reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const { statusCode } = await canvas.get("courses?per_page=10");

    expect(statusCode).toEqual(200);
  });

  it("sends a lone surrogate as U+FFFD", async () => {
    mockPool
      .intercept({ path: "/courses?q=a%EF%BF%BD", method: "GET" })
      .reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const { statusCode } = await canvas.get("courses", { q: "a\uD83D" });

    expect(statusCode).toEqual(200);
  });

  it("sends encoded parameters with .listPages", async () => {
    mockPool
      .intercept({ path: "/courses?q=a%26b", method: "GET" })
      .reply(200, "[]");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const pages = await canvas.listPages("courses", { q: "a&b" }).toArray();

    expect(pages).toHaveLength(1);
  });

  it("sends encoded parameters with .listItems", async () => {
    mockPool
      .intercept({ path: "/courses?q=a%26b", method: "GET" })
      .reply(200, "[1]");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const items = await canvas.listItems("courses", { q: "a&b" }).toArray();

    expect(items).toEqual([1]);
  });
});

// Guards against request forgery: a request to another origin leaks the token
describe("Requests are only sent to the configured Canvas origin", () => {
  let mockAgent: MockAgent;
  let canvasPool: Interceptable;
  let otherPool: Interceptable;
  let httpCanvasPool: Interceptable;
  let prefixPool: Interceptable;

  beforeEach(() => {
    mockAgent = new MockAgent();
    setGlobalDispatcher(mockAgent);

    canvasPool = mockAgent.get("https://canvas.local");
    otherPool = mockAgent.get("https://other.local");
    httpCanvasPool = mockAgent.get("http://canvas.local");
    prefixPool = mockAgent.get("https://canvas.local.other.local");
  });

  it("refuses an absolute URL to another host", async () => {
    otherPool.intercept({ path: "/other", method: "GET" }).reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.get("https://other.local/other").catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/not the configured Canvas origin/);
    expect(error?.stack).toMatch(/canvasApi\.test\.ts/g);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("refuses a protocol-relative URL to another host", async () => {
    otherPool.intercept({ path: "/other", method: "GET" }).reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.get("//other.local/other").catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/not the configured Canvas origin/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("refuses a URL with another scheme on the same host", async () => {
    httpCanvasPool
      .intercept({ path: "/other", method: "GET" })
      .reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas.get("http://canvas.local/other").catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/not the configured Canvas origin/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  // These URLs start with "https://canvas.local" but point to another host
  it("refuses a URL with the configured host as userinfo", async () => {
    otherPool.intercept({ path: "/other", method: "GET" }).reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas
      .get("https://canvas.local@other.local/other")
      .catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/not the configured Canvas origin/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("refuses a host that only starts with the configured host", async () => {
    prefixPool.intercept({ path: "/other", method: "GET" }).reply(200, "{}");

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas
      .get("https://canvas.local.other.local/other")
      .catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/not the configured Canvas origin/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("refuses to follow a `next` link to another host", async () => {
    canvasPool
      .intercept({ path: "/courses/page1", method: "GET" })
      .reply(200, [1, 2, 3], {
        headers: { link: '<https://other.local/courses/page2>; rel="next"' },
      });
    otherPool
      .intercept({ path: "/courses/page2", method: "GET" })
      .reply(200, [4, 5]);

    const canvas = new CanvasApi("https://canvas.local/", "");
    const error = await canvas
      .listItems("courses/page1")
      .toArray()
      .catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/not the configured Canvas origin/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });
});

// Guards against path traversal to other Canvas endpoints
describe("Requests stay under the configured Canvas API path", () => {
  let mockAgent: MockAgent;
  let canvasPool: Interceptable;
  const apiUrl = "https://canvas.local/api/v1/";

  beforeEach(() => {
    mockAgent = new MockAgent();
    mockAgent.disableNetConnect();
    setGlobalDispatcher(mockAgent);

    canvasPool = mockAgent.get("https://canvas.local");
  });

  it("sends a normal endpoint under the API path", async () => {
    canvasPool
      .intercept({ path: "/api/v1/courses/1/users", method: "GET" })
      .reply(200, "{}");

    const canvas = new CanvasApi(apiUrl, "");
    const { statusCode } = await canvas.get("courses/1/users");

    expect(statusCode).toEqual(200);
  });

  it("allows segments that only contain dots among other characters", async () => {
    canvasPool
      .intercept({ path: "/api/v1/files/a..b/.c/...", method: "GET" })
      .reply(200, "{}");

    const canvas = new CanvasApi(apiUrl, "");
    const { statusCode } = await canvas.get("files/a..b/.c/...");

    expect(statusCode).toEqual(200);
  });

  it.each([
    ["above the API path", "courses/1/../../../login/x"],
    ["inside the API path", "courses/../accounts/1/users"],
    ["percent-encoded", "courses/%2e%2E/accounts/1/users"],
    ["half encoded", "courses/.%2e/accounts/1/users"],
    ["with backslashes", "courses\\..\\accounts\\1\\users"],
    ["split by a newline", "courses/.\n./accounts/1/users"],
    ["with a trailing space", "courses/.. "],
    ["with a trailing control character", "courses/..\u0000"],
    ["with leading control characters", "\u0001\u001f../accounts"],
    ["single dot", "courses/./1"],
    ["before a query string", "courses/..?x=1"],
  ])("refuses dot segments %s", async (_, endpoint) => {
    canvasPool.intercept({ path: /.*/, method: "GET" }).reply(200, "{}");

    const canvas = new CanvasApi(apiUrl, "");
    const error = await canvas.get(endpoint).catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/"\." or "\.\." path segments/);
    expect(error?.stack).toMatch(/canvasApi\.test\.ts/g);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("refuses an endpoint with a leading slash", async () => {
    canvasPool.intercept({ path: "/anything", method: "GET" }).reply(200, "{}");

    const canvas = new CanvasApi(apiUrl, "");
    const error = await canvas.get("/anything").catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/outside the configured Canvas API path/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("refuses an endpoint that only shares a prefix with the API path", async () => {
    canvasPool
      .intercept({ path: "/api/v10/courses", method: "GET" })
      .reply(200, "{}");

    const canvas = new CanvasApi(apiUrl, "");
    const error = await canvas.get("/api/v10/courses").catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/outside the configured Canvas API path/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("refuses dot segments in writes with .request", async () => {
    canvasPool.intercept({ path: /.*/, method: "POST" }).reply(200, "{}");

    const canvas = new CanvasApi(apiUrl, "");
    const error = await canvas
      .request("courses/../accounts/1/users?/enrollments", "POST", {})
      .catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });

  it("follows an absolute `next` link under the API path", async () => {
    canvasPool
      .intercept({ path: "/api/v1/courses?page=1", method: "GET" })
      .reply(200, [1, 2], {
        headers: {
          link: '<https://canvas.local/api/v1/courses?page=2>; rel="next"',
        },
      });
    canvasPool
      .intercept({ path: "/api/v1/courses?page=2", method: "GET" })
      .reply(200, [3]);

    const canvas = new CanvasApi(apiUrl, "");
    const items = await canvas.listItems("courses", { page: 1 }).toArray();

    expect(items).toEqual([1, 2, 3]);
  });

  it("refuses to follow a `next` link outside the API path", async () => {
    canvasPool
      .intercept({ path: "/api/v1/courses", method: "GET" })
      .reply(200, [1, 2], {
        headers: { link: '<https://canvas.local/login/x>; rel="next"' },
      });
    canvasPool.intercept({ path: "/login/x", method: "GET" }).reply(200, [3]);

    const canvas = new CanvasApi(apiUrl, "");
    const error = await canvas
      .listItems("courses")
      .toArray()
      .catch((e) => e);

    expect(error?.name).toEqual("CanvasApiRequestError");
    expect(error?.message).toMatch(/outside the configured Canvas API path/);
    expect(mockAgent.pendingInterceptors()).toHaveLength(1);
  });
});
