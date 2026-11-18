var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// node_modules/semver/internal/debug.js
var require_debug = __commonJS({
  "node_modules/semver/internal/debug.js"(exports, module) {
    "use strict";
    var debug = typeof process === "object" && process.env && process.env.NODE_DEBUG && /\bsemver\b/i.test(process.env.NODE_DEBUG) ? (...args) => console.error("SEMVER", ...args) : () => {
    };
    module.exports = debug;
  }
});

// node_modules/semver/internal/constants.js
var require_constants = __commonJS({
  "node_modules/semver/internal/constants.js"(exports, module) {
    "use strict";
    var SEMVER_SPEC_VERSION = "2.0.0";
    var MAX_LENGTH = 256;
    var MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER || /* istanbul ignore next */
    9007199254740991;
    var MAX_SAFE_COMPONENT_LENGTH = 16;
    var MAX_SAFE_BUILD_LENGTH = MAX_LENGTH - 6;
    var WHITESPACE_CHARACTERS = [
      "	",
      "\n",
      "\v",
      "\f",
      "\r",
      " ",
      "\xA0",
      "\u1680",
      "\u2000",
      "\u2001",
      "\u2002",
      "\u2003",
      "\u2004",
      "\u2005",
      "\u2006",
      "\u2007",
      "\u2008",
      "\u2009",
      "\u200A",
      "\u2028",
      "\u2029",
      "\u202F",
      "\u205F",
      "\u3000",
      "\uFEFF"
    ];
    var RELEASE_TYPES = [
      "major",
      "premajor",
      "minor",
      "preminor",
      "patch",
      "prepatch",
      "prerelease"
    ];
    module.exports = {
      MAX_LENGTH,
      MAX_SAFE_COMPONENT_LENGTH,
      MAX_SAFE_BUILD_LENGTH,
      MAX_SAFE_INTEGER,
      WHITESPACE_CHARACTERS,
      RELEASE_TYPES,
      SEMVER_SPEC_VERSION,
      FLAG_INCLUDE_PRERELEASE: 1,
      FLAG_LOOSE: 2
    };
  }
});

// node_modules/semver/internal/re.js
var require_re = __commonJS({
  "node_modules/semver/internal/re.js"(exports, module) {
    "use strict";
    var {
      MAX_SAFE_COMPONENT_LENGTH,
      MAX_SAFE_BUILD_LENGTH,
      MAX_LENGTH
    } = require_constants();
    var debug = require_debug();
    exports = module.exports = {};
    var re = exports.re = [];
    var safeRe = exports.safeRe = [];
    var src = exports.src = [];
    var safeSrc = exports.safeSrc = [];
    var t = exports.t = {};
    var R = 0;
    var LETTERDASHNUMBER = "[a-zA-Z0-9-]";
    var safeRegexReplacements = [
      ["\\s", 1],
      ["\\d", MAX_LENGTH],
      [LETTERDASHNUMBER, MAX_SAFE_BUILD_LENGTH]
    ];
    var makeSafeRegex = (value) => {
      for (const [token, max] of safeRegexReplacements) {
        value = value.split(`${token}*`).join(`${token}{0,${max}}`).split(`${token}+`).join(`${token}{1,${max}}`);
      }
      return value;
    };
    var createToken = (name, value, isGlobal) => {
      const safe = makeSafeRegex(value);
      const index = R++;
      debug(name, index, value);
      t[name] = index;
      src[index] = value;
      safeSrc[index] = safe;
      re[index] = new RegExp(value, isGlobal ? "g" : void 0);
      safeRe[index] = new RegExp(safe, isGlobal ? "g" : void 0);
    };
    createToken("NUMERICIDENTIFIER", "0|[1-9]\\d*");
    createToken("NUMERICIDENTIFIERLOOSE", "\\d+");
    createToken("NONNUMERICIDENTIFIER", `\\d*[a-zA-Z-]${LETTERDASHNUMBER}*`);
    createToken("MAINVERSION", `(${src[t.NUMERICIDENTIFIER]})\\.(${src[t.NUMERICIDENTIFIER]})\\.(${src[t.NUMERICIDENTIFIER]})`);
    createToken("MAINVERSIONLOOSE", `(${src[t.NUMERICIDENTIFIERLOOSE]})\\.(${src[t.NUMERICIDENTIFIERLOOSE]})\\.(${src[t.NUMERICIDENTIFIERLOOSE]})`);
    createToken("PRERELEASEIDENTIFIER", `(?:${src[t.NONNUMERICIDENTIFIER]}|${src[t.NUMERICIDENTIFIER]})`);
    createToken("PRERELEASEIDENTIFIERLOOSE", `(?:${src[t.NONNUMERICIDENTIFIER]}|${src[t.NUMERICIDENTIFIERLOOSE]})`);
    createToken("PRERELEASE", `(?:-(${src[t.PRERELEASEIDENTIFIER]}(?:\\.${src[t.PRERELEASEIDENTIFIER]})*))`);
    createToken("PRERELEASELOOSE", `(?:-?(${src[t.PRERELEASEIDENTIFIERLOOSE]}(?:\\.${src[t.PRERELEASEIDENTIFIERLOOSE]})*))`);
    createToken("BUILDIDENTIFIER", `${LETTERDASHNUMBER}+`);
    createToken("BUILD", `(?:\\+(${src[t.BUILDIDENTIFIER]}(?:\\.${src[t.BUILDIDENTIFIER]})*))`);
    createToken("FULLPLAIN", `v?${src[t.MAINVERSION]}${src[t.PRERELEASE]}?${src[t.BUILD]}?`);
    createToken("FULL", `^${src[t.FULLPLAIN]}$`);
    createToken("LOOSEPLAIN", `[v=\\s]*${src[t.MAINVERSIONLOOSE]}${src[t.PRERELEASELOOSE]}?${src[t.BUILD]}?`);
    createToken("LOOSE", `^${src[t.LOOSEPLAIN]}$`);
    createToken("GTLT", "((?:<|>)?=?)");
    createToken("XRANGEIDENTIFIERLOOSE", `${src[t.NUMERICIDENTIFIERLOOSE]}|x|X|\\*`);
    createToken("XRANGEIDENTIFIER", `${src[t.NUMERICIDENTIFIER]}|x|X|\\*`);
    createToken("XRANGEPLAIN", `[v=\\s]*(${src[t.XRANGEIDENTIFIER]})(?:\\.(${src[t.XRANGEIDENTIFIER]})(?:\\.(${src[t.XRANGEIDENTIFIER]})(?:${src[t.PRERELEASE]})?${src[t.BUILD]}?)?)?`);
    createToken("XRANGEPLAINLOOSE", `[v=\\s]*(${src[t.XRANGEIDENTIFIERLOOSE]})(?:\\.(${src[t.XRANGEIDENTIFIERLOOSE]})(?:\\.(${src[t.XRANGEIDENTIFIERLOOSE]})(?:${src[t.PRERELEASELOOSE]})?${src[t.BUILD]}?)?)?`);
    createToken("XRANGE", `^${src[t.GTLT]}\\s*${src[t.XRANGEPLAIN]}$`);
    createToken("XRANGELOOSE", `^${src[t.GTLT]}\\s*${src[t.XRANGEPLAINLOOSE]}$`);
    createToken("COERCEPLAIN", `${"(^|[^\\d])(\\d{1,"}${MAX_SAFE_COMPONENT_LENGTH}})(?:\\.(\\d{1,${MAX_SAFE_COMPONENT_LENGTH}}))?(?:\\.(\\d{1,${MAX_SAFE_COMPONENT_LENGTH}}))?`);
    createToken("COERCE", `${src[t.COERCEPLAIN]}(?:$|[^\\d])`);
    createToken("COERCEFULL", src[t.COERCEPLAIN] + `(?:${src[t.PRERELEASE]})?(?:${src[t.BUILD]})?(?:$|[^\\d])`);
    createToken("COERCERTL", src[t.COERCE], true);
    createToken("COERCERTLFULL", src[t.COERCEFULL], true);
    createToken("LONETILDE", "(?:~>?)");
    createToken("TILDETRIM", `(\\s*)${src[t.LONETILDE]}\\s+`, true);
    exports.tildeTrimReplace = "$1~";
    createToken("TILDE", `^${src[t.LONETILDE]}${src[t.XRANGEPLAIN]}$`);
    createToken("TILDELOOSE", `^${src[t.LONETILDE]}${src[t.XRANGEPLAINLOOSE]}$`);
    createToken("LONECARET", "(?:\\^)");
    createToken("CARETTRIM", `(\\s*)${src[t.LONECARET]}\\s+`, true);
    exports.caretTrimReplace = "$1^";
    createToken("CARET", `^${src[t.LONECARET]}${src[t.XRANGEPLAIN]}$`);
    createToken("CARETLOOSE", `^${src[t.LONECARET]}${src[t.XRANGEPLAINLOOSE]}$`);
    createToken("COMPARATORLOOSE", `^${src[t.GTLT]}\\s*(${src[t.LOOSEPLAIN]})$|^$`);
    createToken("COMPARATOR", `^${src[t.GTLT]}\\s*(${src[t.FULLPLAIN]})$|^$`);
    createToken("COMPARATORTRIM", `(\\s*)${src[t.GTLT]}\\s*(${src[t.LOOSEPLAIN]}|${src[t.XRANGEPLAIN]})`, true);
    exports.comparatorTrimReplace = "$1$2$3";
    createToken("HYPHENRANGE", `^\\s*(${src[t.XRANGEPLAIN]})\\s+-\\s+(${src[t.XRANGEPLAIN]})\\s*$`);
    createToken("HYPHENRANGELOOSE", `^\\s*(${src[t.XRANGEPLAINLOOSE]})\\s+-\\s+(${src[t.XRANGEPLAINLOOSE]})\\s*$`);
    createToken("STAR", "(<|>)?=?\\s*\\*");
    createToken("GTE0", "^\\s*>=\\s*0\\.0\\.0\\s*$");
    createToken("GTE0PRE", "^\\s*>=\\s*0\\.0\\.0-0\\s*$");
  }
});

// node_modules/semver/internal/parse-options.js
var require_parse_options = __commonJS({
  "node_modules/semver/internal/parse-options.js"(exports, module) {
    "use strict";
    var looseOption = Object.freeze({ loose: true });
    var emptyOpts = Object.freeze({});
    var parseOptions = (options) => {
      if (!options) {
        return emptyOpts;
      }
      if (typeof options !== "object") {
        return looseOption;
      }
      return options;
    };
    module.exports = parseOptions;
  }
});

// node_modules/semver/internal/identifiers.js
var require_identifiers = __commonJS({
  "node_modules/semver/internal/identifiers.js"(exports, module) {
    "use strict";
    var numeric = /^[0-9]+$/;
    var compareIdentifiers = (a, b) => {
      if (typeof a === "number" && typeof b === "number") {
        return a === b ? 0 : a < b ? -1 : 1;
      }
      const anum = numeric.test(a);
      const bnum = numeric.test(b);
      if (anum && bnum) {
        a = +a;
        b = +b;
      }
      return a === b ? 0 : anum && !bnum ? -1 : bnum && !anum ? 1 : a < b ? -1 : 1;
    };
    var rcompareIdentifiers = (a, b) => compareIdentifiers(b, a);
    module.exports = {
      compareIdentifiers,
      rcompareIdentifiers
    };
  }
});

// node_modules/semver/classes/semver.js
var require_semver = __commonJS({
  "node_modules/semver/classes/semver.js"(exports, module) {
    "use strict";
    var debug = require_debug();
    var { MAX_LENGTH, MAX_SAFE_INTEGER } = require_constants();
    var { safeRe: re, t } = require_re();
    var parseOptions = require_parse_options();
    var { compareIdentifiers } = require_identifiers();
    var isPrereleaseIdentifier = (prerelease, identifier) => {
      const identifiers = identifier.split(".");
      if (identifiers.length > prerelease.length) {
        return false;
      }
      for (let i = 0; i < identifiers.length; i++) {
        if (compareIdentifiers(prerelease[i], identifiers[i]) !== 0) {
          return false;
        }
      }
      return true;
    };
    var SemVer = class _SemVer {
      constructor(version, options) {
        options = parseOptions(options);
        if (version instanceof _SemVer) {
          if (version.loose === !!options.loose && version.includePrerelease === !!options.includePrerelease) {
            return version;
          } else {
            version = version.version;
          }
        } else if (typeof version !== "string") {
          throw new TypeError(`Invalid version. Must be a string. Got type "${typeof version}".`);
        }
        if (version.length > MAX_LENGTH) {
          throw new TypeError(
            `version is longer than ${MAX_LENGTH} characters`
          );
        }
        debug("SemVer", version, options);
        this.options = options;
        this.loose = !!options.loose;
        this.includePrerelease = !!options.includePrerelease;
        const m = version.trim().match(options.loose ? re[t.LOOSE] : re[t.FULL]);
        if (!m) {
          throw new TypeError(`Invalid Version: ${version}`);
        }
        this.raw = version;
        this.major = +m[1];
        this.minor = +m[2];
        this.patch = +m[3];
        if (this.major > MAX_SAFE_INTEGER || this.major < 0) {
          throw new TypeError("Invalid major version");
        }
        if (this.minor > MAX_SAFE_INTEGER || this.minor < 0) {
          throw new TypeError("Invalid minor version");
        }
        if (this.patch > MAX_SAFE_INTEGER || this.patch < 0) {
          throw new TypeError("Invalid patch version");
        }
        if (!m[4]) {
          this.prerelease = [];
        } else {
          this.prerelease = m[4].split(".").map((id) => {
            if (/^[0-9]+$/.test(id)) {
              const num = +id;
              if (num >= 0 && num < MAX_SAFE_INTEGER) {
                return num;
              }
            }
            return id;
          });
        }
        this.build = m[5] ? m[5].split(".") : [];
        this.format();
      }
      format() {
        this.version = `${this.major}.${this.minor}.${this.patch}`;
        if (this.prerelease.length) {
          this.version += `-${this.prerelease.join(".")}`;
        }
        return this.version;
      }
      toString() {
        return this.version;
      }
      compare(other) {
        debug("SemVer.compare", this.version, this.options, other);
        if (!(other instanceof _SemVer)) {
          if (typeof other === "string" && other === this.version) {
            return 0;
          }
          other = new _SemVer(other, this.options);
        }
        if (other.version === this.version) {
          return 0;
        }
        return this.compareMain(other) || this.comparePre(other);
      }
      compareMain(other) {
        if (!(other instanceof _SemVer)) {
          other = new _SemVer(other, this.options);
        }
        if (this.major < other.major) {
          return -1;
        }
        if (this.major > other.major) {
          return 1;
        }
        if (this.minor < other.minor) {
          return -1;
        }
        if (this.minor > other.minor) {
          return 1;
        }
        if (this.patch < other.patch) {
          return -1;
        }
        if (this.patch > other.patch) {
          return 1;
        }
        return 0;
      }
      comparePre(other) {
        if (!(other instanceof _SemVer)) {
          other = new _SemVer(other, this.options);
        }
        if (this.prerelease.length && !other.prerelease.length) {
          return -1;
        } else if (!this.prerelease.length && other.prerelease.length) {
          return 1;
        } else if (!this.prerelease.length && !other.prerelease.length) {
          return 0;
        }
        let i = 0;
        do {
          const a = this.prerelease[i];
          const b = other.prerelease[i];
          debug("prerelease compare", i, a, b);
          if (a === void 0 && b === void 0) {
            return 0;
          } else if (b === void 0) {
            return 1;
          } else if (a === void 0) {
            return -1;
          } else if (a === b) {
            continue;
          } else {
            return compareIdentifiers(a, b);
          }
        } while (++i);
      }
      compareBuild(other) {
        if (!(other instanceof _SemVer)) {
          other = new _SemVer(other, this.options);
        }
        let i = 0;
        do {
          const a = this.build[i];
          const b = other.build[i];
          debug("build compare", i, a, b);
          if (a === void 0 && b === void 0) {
            return 0;
          } else if (b === void 0) {
            return 1;
          } else if (a === void 0) {
            return -1;
          } else if (a === b) {
            continue;
          } else {
            return compareIdentifiers(a, b);
          }
        } while (++i);
      }
      // preminor will bump the version up to the next minor release, and immediately
      // down to pre-release. premajor and prepatch work the same way.
      inc(release, identifier, identifierBase) {
        if (release.startsWith("pre")) {
          if (!identifier && identifierBase === false) {
            throw new Error("invalid increment argument: identifier is empty");
          }
          if (identifier) {
            const match = `-${identifier}`.match(this.options.loose ? re[t.PRERELEASELOOSE] : re[t.PRERELEASE]);
            if (!match || match[1] !== identifier) {
              throw new Error(`invalid identifier: ${identifier}`);
            }
          }
        }
        switch (release) {
          case "premajor":
            this.prerelease.length = 0;
            this.patch = 0;
            this.minor = 0;
            this.major++;
            this.inc("pre", identifier, identifierBase);
            break;
          case "preminor":
            this.prerelease.length = 0;
            this.patch = 0;
            this.minor++;
            this.inc("pre", identifier, identifierBase);
            break;
          case "prepatch":
            this.prerelease.length = 0;
            this.inc("patch", identifier, identifierBase);
            this.inc("pre", identifier, identifierBase);
            break;
          // If the input is a non-prerelease version, this acts the same as
          // prepatch.
          case "prerelease":
            if (this.prerelease.length === 0) {
              this.inc("patch", identifier, identifierBase);
            }
            this.inc("pre", identifier, identifierBase);
            break;
          case "release":
            if (this.prerelease.length === 0) {
              throw new Error(`version ${this.raw} is not a prerelease`);
            }
            this.prerelease.length = 0;
            break;
          case "major":
            if (this.minor !== 0 || this.patch !== 0 || this.prerelease.length === 0) {
              this.major++;
            }
            this.minor = 0;
            this.patch = 0;
            this.prerelease = [];
            break;
          case "minor":
            if (this.patch !== 0 || this.prerelease.length === 0) {
              this.minor++;
            }
            this.patch = 0;
            this.prerelease = [];
            break;
          case "patch":
            if (this.prerelease.length === 0) {
              this.patch++;
            }
            this.prerelease = [];
            break;
          // This probably shouldn't be used publicly.
          // 1.0.0 'pre' would become 1.0.0-0 which is the wrong direction.
          case "pre": {
            const base = Number(identifierBase) ? 1 : 0;
            if (this.prerelease.length === 0) {
              this.prerelease = [base];
            } else {
              let i = this.prerelease.length;
              while (--i >= 0) {
                if (typeof this.prerelease[i] === "number") {
                  this.prerelease[i]++;
                  i = -2;
                }
              }
              if (i === -1) {
                if (identifier === this.prerelease.join(".") && identifierBase === false) {
                  throw new Error("invalid increment argument: identifier already exists");
                }
                this.prerelease.push(base);
              }
            }
            if (identifier) {
              let prerelease = [identifier, base];
              if (identifierBase === false) {
                prerelease = [identifier];
              }
              if (isPrereleaseIdentifier(this.prerelease, identifier)) {
                const prereleaseBase = this.prerelease[identifier.split(".").length];
                if (isNaN(prereleaseBase)) {
                  this.prerelease = prerelease;
                }
              } else {
                this.prerelease = prerelease;
              }
            }
            break;
          }
          default:
            throw new Error(`invalid increment argument: ${release}`);
        }
        this.raw = this.format();
        if (this.build.length) {
          this.raw += `+${this.build.join(".")}`;
        }
        return this;
      }
    };
    module.exports = SemVer;
  }
});

// node_modules/semver/functions/major.js
var require_major = __commonJS({
  "node_modules/semver/functions/major.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var major2 = (a, loose) => new SemVer(a, loose).major;
    module.exports = major2;
  }
});

// node_modules/semver/functions/parse.js
var require_parse = __commonJS({
  "node_modules/semver/functions/parse.js"(exports, module) {
    "use strict";
    var SemVer = require_semver();
    var parse = (version, options, throwErrors = false) => {
      if (version instanceof SemVer) {
        return version;
      }
      try {
        return new SemVer(version, options);
      } catch (er) {
        if (!throwErrors) {
          return null;
        }
        throw er;
      }
    };
    module.exports = parse;
  }
});

// node_modules/semver/functions/valid.js
var require_valid = __commonJS({
  "node_modules/semver/functions/valid.js"(exports, module) {
    "use strict";
    var parse = require_parse();
    var valid2 = (version, options) => {
      const v = parse(version, options);
      return v ? v.version : null;
    };
    module.exports = valid2;
  }
});

// node_modules/@nextcloud/event-bus/dist/index.mjs
var import_major = __toESM(require_major(), 1);
var import_valid = __toESM(require_valid(), 1);
var ProxyBus = class {
  bus;
  constructor(bus2) {
    if (typeof bus2.getVersion !== "function" || !(0, import_valid.default)(bus2.getVersion())) {
      console.warn("Proxying an event bus with an unknown or invalid version");
    } else if ((0, import_major.default)(bus2.getVersion()) !== (0, import_major.default)(this.getVersion())) {
      console.warn(
        "Proxying an event bus of version " + bus2.getVersion() + " with " + this.getVersion()
      );
    }
    this.bus = bus2;
  }
  getVersion() {
    return "3.3.3";
  }
  subscribe(name, handler) {
    this.bus.subscribe(name, handler);
  }
  unsubscribe(name, handler) {
    this.bus.unsubscribe(name, handler);
  }
  emit(name, ...event) {
    this.bus.emit(name, ...event);
  }
};
var SimpleBus = class {
  handlers = /* @__PURE__ */ new Map();
  getVersion() {
    return "3.3.3";
  }
  subscribe(name, handler) {
    this.handlers.set(
      name,
      (this.handlers.get(name) || []).concat(
        handler
      )
    );
  }
  unsubscribe(name, handler) {
    this.handlers.set(
      name,
      (this.handlers.get(name) || []).filter((h) => h !== handler)
    );
  }
  emit(name, ...event) {
    const handlers = this.handlers.get(name) || [];
    handlers.forEach((h) => {
      try {
        ;
        h(event[0]);
      } catch (e) {
        console.error("could not invoke event listener", e);
      }
    });
  }
};
var bus = null;
function getBus() {
  if (bus !== null) {
    return bus;
  }
  if (typeof window === "undefined") {
    return new Proxy({}, {
      get: () => {
        return () => console.error(
          "Window not available, EventBus can not be established!"
        );
      }
    });
  }
  if (window.OC?._eventBus && typeof window._nc_event_bus === "undefined") {
    console.warn(
      "found old event bus instance at OC._eventBus. Update your version!"
    );
    window._nc_event_bus = window.OC._eventBus;
  }
  if (typeof window?._nc_event_bus !== "undefined") {
    bus = new ProxyBus(window._nc_event_bus);
  } else {
    bus = window._nc_event_bus = new SimpleBus();
  }
  return bus;
}
function subscribe(name, handler) {
  getBus().subscribe(name, handler);
}
function emit(name, ...event) {
  getBus().emit(name, ...event);
}

// node_modules/@nextcloud/router/dist/index.mjs
function _generateUrlPath(url, params, options) {
  const allOptions = { escape: true, ...options || {} };
  const _build = function(text, vars) {
    vars = vars || {};
    return text.replace(/{([^{}]*)}/g, function(a, b) {
      const r = vars[b];
      if (allOptions.escape) {
        return typeof r === "string" || typeof r === "number" ? encodeURIComponent(r.toString()) : encodeURIComponent(a);
      } else {
        return typeof r === "string" || typeof r === "number" ? r.toString() : a;
      }
    });
  };
  if (url.charAt(0) !== "/") {
    url = "/" + url;
  }
  return _build(url, params || {});
}
function generateUrl(url, params, options) {
  const allOptions = { noRewrite: false, ...options || {} };
  ensureBaseUrlInNonDomEnvironment(allOptions);
  const baseOrRootURL = options?.baseURL ?? getRootUrl();
  if (!allOptions.noRewrite && typeof window !== "undefined" && window.OC?.config?.modRewriteWorking === true) {
    return baseOrRootURL + _generateUrlPath(url, params, options);
  }
  return baseOrRootURL + "/index.php" + _generateUrlPath(url, params, options);
}
function generateFilePath(app, type, file) {
  ensureDomEnvironment();
  const isCore = window.OC?.coreApps?.includes(app) ?? false;
  const isPHP = file.slice(-3) === "php";
  let link = getRootUrl();
  if (isPHP && !isCore) {
    link += `/index.php/apps/${app}`;
    if (type) {
      link += `/${encodeURI(type)}`;
    }
    if (file !== "index.php") {
      link += `/${file}`;
    }
  } else if (!isPHP && !isCore) {
    link = getAppRootUrl(app);
    if (type) {
      link += `/${type}/`;
    }
    if (link.at(-1) !== "/") {
      link += "/";
    }
    link += file;
  } else {
    if ((app === "settings" || app === "core" || app === "search") && type === "ajax") {
      link += "/index.php";
    }
    if (app) {
      link += `/${app}`;
    }
    if (type) {
      link += `/${type}`;
    }
    link += `/${file}`;
  }
  return link;
}
function getRootUrl() {
  ensureDomEnvironment();
  let webroot = window._oc_webroot;
  if (typeof webroot === "undefined") {
    webroot = location.pathname;
    const pos = webroot.indexOf("/index.php/");
    if (pos !== -1) {
      webroot = webroot.slice(0, pos);
    } else {
      const index = webroot.indexOf("/", 1);
      webroot = webroot.slice(0, index > 0 ? index : void 0);
    }
  }
  return webroot;
}
function getAppRootUrl(app) {
  ensureDomEnvironment();
  const webroots = window._oc_appswebroots ?? {};
  return webroots[app] ?? "";
}
function ensureDomEnvironment() {
  if (typeof window === "undefined") {
    throw new Error("This function is only available in a DOM environment");
  }
}
function ensureBaseUrlInNonDomEnvironment(options) {
  if (typeof window === "undefined" && !options?.baseURL) {
    throw new Error("This function requires baseURL option to be provided in non-DOM environments");
  }
}

// node_modules/@nextcloud/browser-storage/dist/ScopedStorage.js
var ScopedStorage = class _ScopedStorage {
  static GLOBAL_SCOPE_VOLATILE = "nextcloud_vol";
  static GLOBAL_SCOPE_PERSISTENT = "nextcloud_per";
  scope;
  wrapped;
  constructor(scope, wrapped, persistent) {
    this.scope = `${persistent ? _ScopedStorage.GLOBAL_SCOPE_PERSISTENT : _ScopedStorage.GLOBAL_SCOPE_VOLATILE}_${btoa(scope)}_`;
    this.wrapped = wrapped;
  }
  scopeKey(key) {
    return `${this.scope}${key}`;
  }
  setItem(key, value) {
    this.wrapped.setItem(this.scopeKey(key), value);
  }
  getItem(key) {
    return this.wrapped.getItem(this.scopeKey(key));
  }
  removeItem(key) {
    this.wrapped.removeItem(this.scopeKey(key));
  }
  clear() {
    Object.keys(this.wrapped).filter((key) => key.startsWith(this.scope)).map(this.wrapped.removeItem.bind(this.wrapped));
  }
};

// node_modules/@nextcloud/browser-storage/dist/StorageBuilder.js
var StorageBuilder = class {
  appId;
  persisted = false;
  clearedOnLogout = false;
  constructor(appId) {
    this.appId = appId;
  }
  persist(persist = true) {
    this.persisted = persist;
    return this;
  }
  clearOnLogout(clear = true) {
    this.clearedOnLogout = clear;
    return this;
  }
  build() {
    return new ScopedStorage(this.appId, this.persisted ? window.localStorage : window.sessionStorage, !this.clearedOnLogout);
  }
};

// node_modules/@nextcloud/browser-storage/dist/index.js
function getBuilder(appId) {
  return new StorageBuilder(appId);
}

// node_modules/@nextcloud/auth/dist/index.mjs
_subscribeToTokenUpdates();
function setRequestToken(token) {
  if (!token || typeof token !== "string") {
    throw new Error("Invalid CSRF token given", { cause: { token } });
  }
  if (globalThis._nc_auth_requestToken === token) {
    return;
  }
  globalThis._nc_auth_requestToken = token;
  if (globalThis.document) {
    document.head.dataset.requesttoken = token;
  }
  emit("csrf-token-update", { token, _internal: true });
}
function _subscribeToTokenUpdates() {
  subscribe("csrf-token-update", ({ token, _internal }) => {
    if (!_internal) {
      setRequestToken(token);
    }
  });
}
var browserStorage = getBuilder("public").persist().build();
var currentUser;
function getAttribute(el, attribute) {
  if (el) {
    return el.getAttribute(attribute);
  }
  return null;
}
function getCurrentUser() {
  if (currentUser !== void 0) {
    return currentUser;
  }
  const head = document?.getElementsByTagName("head")[0];
  if (!head) {
    return null;
  }
  const uid = getAttribute(head, "data-user");
  if (uid === null) {
    currentUser = null;
    return currentUser;
  }
  currentUser = {
    uid,
    displayName: getAttribute(head, "data-user-displayname"),
    isAdmin: !!window._oc_isadmin
  };
  return currentUser;
}

// node_modules/@nextcloud/initial-state/dist/index.js
function loadState(app, key, fallback) {
  const selector = `#initial-state-${app}-${key}`;
  if (window._nc_initial_state?.has(selector)) {
    return window._nc_initial_state.get(selector);
  } else if (!window._nc_initial_state) {
    window._nc_initial_state = /* @__PURE__ */ new Map();
  }
  const elem = document.querySelector(selector);
  if (elem === null) {
    if (fallback !== void 0) {
      return fallback;
    }
    throw new Error(`Could not find initial state ${key} of ${app}`);
  }
  try {
    const parsedValue = JSON.parse(atob(elem.value));
    window._nc_initial_state.set(selector, parsedValue);
    return parsedValue;
  } catch (error) {
    console.error("[@nextcloud/initial-state] Could not parse initial state", { key, app, error });
    if (fallback !== void 0) {
      return fallback;
    }
    throw new Error(`Could not parse initial state ${key} of ${app}`, { cause: error });
  }
}

// node_modules/@nextcloud/files/dist/globalScope.mjs
window._nc_files_scope ??= {};
window._nc_files_scope.v4_0 ??= {};
var scopedGlobals = window._nc_files_scope.v4_0;

// node_modules/@nextcloud/logger/dist/index.mjs
var LogLevel = /* @__PURE__ */ ((LogLevel2) => {
  LogLevel2[LogLevel2["Debug"] = 0] = "Debug";
  LogLevel2[LogLevel2["Info"] = 1] = "Info";
  LogLevel2[LogLevel2["Warn"] = 2] = "Warn";
  LogLevel2[LogLevel2["Error"] = 3] = "Error";
  LogLevel2[LogLevel2["Fatal"] = 4] = "Fatal";
  return LogLevel2;
})(LogLevel || {});
var ConsoleLogger = class {
  context;
  constructor(context) {
    this.context = context || {};
  }
  formatMessage(message, level, context) {
    let msg = "[" + LogLevel[level].toUpperCase() + "] ";
    if (context && context.app) {
      msg += context.app + ": ";
    }
    if (typeof message === "string") return msg + message;
    msg += `Unexpected ${message.name}`;
    if (message.message) msg += ` "${message.message}"`;
    if (level === LogLevel.Debug && message.stack) msg += `

Stack trace:
${message.stack}`;
    return msg;
  }
  log(level, message, context) {
    if (typeof this.context?.level === "number" && level < this.context?.level) {
      return;
    }
    if (typeof message === "object" && context?.error === void 0) {
      context.error = message;
    }
    switch (level) {
      case LogLevel.Debug:
        console.debug(this.formatMessage(message, LogLevel.Debug, context), context);
        break;
      case LogLevel.Info:
        console.info(this.formatMessage(message, LogLevel.Info, context), context);
        break;
      case LogLevel.Warn:
        console.warn(this.formatMessage(message, LogLevel.Warn, context), context);
        break;
      case LogLevel.Error:
        console.error(this.formatMessage(message, LogLevel.Error, context), context);
        break;
      case LogLevel.Fatal:
      default:
        console.error(this.formatMessage(message, LogLevel.Fatal, context), context);
        break;
    }
  }
  debug(message, context) {
    this.log(LogLevel.Debug, message, Object.assign({}, this.context, context));
  }
  info(message, context) {
    this.log(LogLevel.Info, message, Object.assign({}, this.context, context));
  }
  warn(message, context) {
    this.log(LogLevel.Warn, message, Object.assign({}, this.context, context));
  }
  error(message, context) {
    this.log(LogLevel.Error, message, Object.assign({}, this.context, context));
  }
  fatal(message, context) {
    this.log(LogLevel.Fatal, message, Object.assign({}, this.context, context));
  }
};
function buildConsoleLogger(context) {
  return new ConsoleLogger(context);
}
var LoggerBuilder = class {
  context;
  factory;
  constructor(factory) {
    this.context = {};
    this.factory = factory;
  }
  /**
   * Set the app name within the logging context
   *
   * @param appId App name
   */
  setApp(appId) {
    this.context.app = appId;
    return this;
  }
  /**
   * Set the logging level within the logging context
   *
   * @param level Logging level
   */
  setLogLevel(level) {
    this.context.level = level;
    return this;
  }
  /* eslint-disable jsdoc/no-undefined-types */
  /**
   * Set the user id within the logging context
   * @param uid User ID
   * @see {@link detectUser}
   */
  /* eslint-enable jsdoc/no-undefined-types */
  setUid(uid) {
    this.context.uid = uid;
    return this;
  }
  /**
   * Detect the currently logged in user and set the user id within the logging context
   */
  detectUser() {
    const user = getCurrentUser();
    if (user !== null) {
      this.context.uid = user.uid;
    }
    return this;
  }
  /**
   * Detect and use logging level configured in nextcloud config
   */
  detectLogLevel() {
    const self = this;
    const onLoaded = () => {
      if (document.readyState === "complete" || document.readyState === "interactive") {
        self.context.level = window._oc_config?.loglevel ?? LogLevel.Warn;
        if (window._oc_debug) {
          self.context.level = LogLevel.Debug;
        }
        document.removeEventListener("readystatechange", onLoaded);
      } else {
        document.addEventListener("readystatechange", onLoaded);
      }
    };
    onLoaded();
    return this;
  }
  /** Build a logger using the logging context and factory */
  build() {
    if (this.context.level === void 0) {
      this.detectLogLevel();
    }
    return this.factory(this.context);
  }
};
function getLoggerBuilder() {
  return new LoggerBuilder(buildConsoleLogger);
}

// node_modules/@nextcloud/files/dist/utils/logger.mjs
var logger = getLoggerBuilder().setApp("@nextcloud/files").detectUser().build();

// node_modules/@nextcloud/files/dist/dav/davProperties.mjs
var defaultDavProperties = [
  "d:getcontentlength",
  "d:getcontenttype",
  "d:getetag",
  "d:getlastmodified",
  "d:creationdate",
  "d:displayname",
  "d:quota-available-bytes",
  "d:resourcetype",
  "nc:has-preview",
  "nc:is-encrypted",
  "nc:mount-type",
  "oc:comments-unread",
  "oc:favorite",
  "oc:fileid",
  "oc:owner-display-name",
  "oc:owner-id",
  "oc:permissions",
  "oc:size",
  "nc:upload_time"
];
var defaultDavNamespaces = {
  d: "DAV:",
  nc: "http://nextcloud.org/ns",
  oc: "http://owncloud.org/ns",
  ocs: "http://open-collaboration-services.org/ns"
};
function registerDavProperty(prop, namespace = { nc: "http://nextcloud.org/ns" }) {
  scopedGlobals.davNamespaces ??= { ...defaultDavNamespaces };
  scopedGlobals.davProperties ??= [...defaultDavProperties];
  const namespaces = { ...scopedGlobals.davNamespaces, ...namespace };
  if (scopedGlobals.davProperties.find((search) => search === prop)) {
    logger.warn(`${prop} already registered`, { prop });
    return false;
  }
  if (prop.startsWith("<") || prop.split(":").length !== 2) {
    logger.error(`${prop} is not valid. See example: 'oc:fileid'`, { prop });
    return false;
  }
  const ns = prop.split(":")[0];
  if (!namespaces[ns]) {
    logger.error(`${prop} namespace unknown`, { prop, namespaces });
    return false;
  }
  scopedGlobals.davProperties.push(prop);
  scopedGlobals.davNamespaces = namespaces;
  return true;
}

// src/variants-ui.js
function formatFileSize(bytes) {
  const size = Number(bytes);
  if (!Number.isFinite(size) || size < 0) return "Unknown size";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unit = size < 1e3 ? 0 : Math.min(Math.floor(Math.log(size) / Math.log(1e3)), units.length - 1);
  const value = size / 1e3 ** unit;
  return `${new Intl.NumberFormat(void 0, { maximumFractionDigits: unit === 0 ? 0 : value < 10 ? 2 : 1 }).format(value)} ${units[unit]}`;
}
function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  if (className) element.className = className;
  return element;
}
async function api(path, data, signal) {
  const response = await fetch(generateUrl(`/apps/photo_variants${path}`), {
    method: data ? "POST" : "GET",
    credentials: "same-origin",
    signal,
    headers: { Accept: "application/json", ...data ? {
      "Content-Type": "application/json",
      requesttoken: globalThis.OC?.requestToken || document.head?.dataset.requesttoken || ""
    } : {} },
    ...data ? { body: JSON.stringify(data) } : {}
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.message || "Unable to load photo variants");
  return result;
}
function button(label, action, className) {
  const element = node("button", label, className);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}
function openDialog(title) {
  const dialog = node("dialog", null, "pv-dialog");
  dialog.setAttribute("aria-label", title);
  const header = node("header");
  header.append(node("h2", title), button("Close", () => dialog.close()));
  dialog.append(header);
  dialog.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      dialog.close();
    }
  });
  dialog.addEventListener("keyup", (event) => event.stopPropagation());
  const previous = document.activeElement;
  const escape = (event) => {
    const open = [...document.querySelectorAll("dialog.pv-dialog[open]")];
    if (event.key === "Escape" && open.at(-1) === dialog) {
      event.preventDefault();
      event.stopImmediatePropagation();
      dialog.close();
    }
  };
  document.addEventListener("keydown", escape, true);
  dialog.addEventListener("close", () => {
    document.removeEventListener("keydown", escape, true);
    dialog.remove();
    if (previous?.isConnected) previous.focus();
  }, { once: true });
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}
function photoCard(photo, preferred = false) {
  const card = node("article", null, "pv-photo");
  const image = node("img");
  image.src = photo.preview;
  image.alt = photo.name;
  image.loading = "lazy";
  const zoom = button("", () => {
    const dialog = openDialog(photo.name);
    const large = node("img", null, "pv-large-image");
    large.src = photo.preview;
    large.alt = photo.name;
    dialog.append(large, node("p", photo.path));
  }, "pv-preview-button");
  zoom.setAttribute("aria-label", `Enlarge ${photo.name}`);
  zoom.append(image);
  image.addEventListener("error", () => {
    zoom.replaceChildren(node("span", "Preview unavailable \u2014 original is still downloadable"));
  }, { once: true });
  card.append(zoom, node("h3", photo.name));
  if (preferred) card.append(node("strong", "Displayed version", "pv-badge"));
  const size = node("p", `${photo.isRaw ? "RAW \xB7 " : ""}${photo.format} \xB7 ${formatFileSize(photo.size)}`);
  size.title = `${new Intl.NumberFormat().format(photo.size)} bytes`;
  card.append(size);
  if (photo.width && photo.height) card.append(node("p", `${photo.width} \xD7 ${photo.height}`));
  if (photo.captureTime) card.append(node("p", new Date(photo.captureTime * 1e3).toLocaleString()));
  card.append(node("p", photo.path, "pv-path"));
  const download = node("a", photo.isRaw ? "Download original RAW" : "Download this version");
  download.href = photo.download;
  download.download = photo.name;
  card.append(download);
  return card;
}
async function showStack(fileId) {
  const dialog = openDialog("Photo variants");
  const content = node("div", "Loading variants\u2026");
  dialog.append(content);
  let stack;
  let busy = false;
  const render = () => {
    content.replaceChildren(node("p", "Every file is preserved. Changing the displayed version updates the gallery after refresh."));
    const grid = node("div", null, "pv-grid");
    for (const photo of stack.members) {
      const card = photoCard(photo, photo.id === stack.preferredId);
      if (photo.canPrefer && photo.id !== stack.preferredId) card.append(button("Display this version", () => change("prefer", photo.id)));
      if (photo.id !== stack.preferredId) card.append(button("Unlink from stack", () => change("unlink", stack.preferredId, photo.id)));
      grid.append(card);
    }
    content.append(grid);
    const review = node("a", "Review suggested variants");
    review.href = generateUrl("/apps/photo_variants/");
    content.append(review);
  };
  const change = async (action, preferredId, removeId = 0) => {
    if (busy) return;
    if (action === "unlink" && !window.confirm("Unlink this version? Both files will remain, and it will appear separately in the gallery.")) return;
    busy = true;
    for (const control of content.querySelectorAll("button")) control.disabled = true;
    try {
      stack = await api(`/stacks/${fileId}`, { revision: stack.revision, action, preferredId, removeId });
      fileId = stack.preferredId;
      if (!dialog.isConnected) return;
      render();
      dialog.querySelector("header button")?.focus();
      document.dispatchEvent(new CustomEvent("photo-variants:changed"));
    } catch (error) {
      if (dialog.isConnected) content.prepend(node("p", error.message, "pv-error"));
    } finally {
      busy = false;
      for (const control of content.querySelectorAll("button")) control.disabled = false;
    }
  };
  try {
    stack = await api(`/stacks/${fileId}`);
    if (dialog.isConnected) render();
  } catch (error) {
    if (dialog.isConnected) content.textContent = error.message;
  }
}

// src/originals.js
function previewFileId(source, origin = window.location.origin) {
  try {
    const url = new URL(source, origin);
    if (url.origin !== origin) return null;
    const query = url.searchParams.get("fileId") || url.searchParams.get("fileid");
    if (query && /^\d+$/.test(query)) return Number(query);
    const match = url.pathname.match(/\/apps\/memories\/api\/image\/(?:preview|decodable)\/(\d+)(?:\/|$)/);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}
function currentViewer(document2) {
  const memories = document2.querySelector(".memories-viewer.fully-opened");
  if (memories) {
    const active = globalThis._m?.viewer?.photoswipe?.currSlide;
    const fileId = Number(active?.data?.photo?.fileid);
    if (Number.isSafeInteger(fileId) && fileId > 0 && active.holderElement?.classList.contains("active")) {
      return { element: memories, id: fileId };
    }
    const slide = document2.querySelector('.pswp--open .pswp__item[aria-hidden="false"]');
    const ids2 = new Set([...slide?.querySelectorAll("img, video[poster]") || []].map((element) => previewFileId(element.currentSrc || element.src || element.poster)).filter(Boolean));
    return ids2.size === 1 ? { element: memories, id: [...ids2][0] } : null;
  }
  const viewer = document2.querySelector("#viewer");
  if (!viewer) return null;
  for (const element of [viewer, ...viewer.querySelectorAll(".viewer__file--active")]) {
    let component = element.__vue__ || element.__vueParentComponent?.proxy;
    for (let depth = 0; component && depth < 8; depth++, component = component.$parent) {
      const id = component.currentFile?.fileid;
      if (Number.isSafeInteger(Number(id)) && Number(id) > 0) return { element: viewer, id: Number(id) };
    }
  }
  const ids = new Set([...viewer.querySelectorAll(".viewer__file--active img")].map((image) => previewFileId(image.currentSrc || image.src)).filter(Boolean));
  return ids.size === 1 ? { element: viewer, id: [...ids][0] } : null;
}
function startOriginalControls() {
  let current = null;
  let panel = null;
  let abort = null;
  let scheduled = false;
  const update = async () => {
    scheduled = false;
    const context = currentViewer(document);
    if (context?.id === current?.id && context?.element === current?.element) return;
    abort?.abort();
    panel?.remove();
    panel = null;
    current = context;
    if (!context) return;
    abort = new AbortController();
    const signal = abort.signal;
    try {
      const [response, stack] = await Promise.all([fetch(generateUrl(`/apps/photo_variants/originals/${context.id}`), {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
        signal
      }), api(`/stacks/${context.id}`, null, signal)]);
      if (!response.ok) return;
      const { originals = [] } = await response.json();
      if (signal.aborted || context !== current || !context.element.isConnected || stack.members.length < 2) return;
      panel = document.createElement("div");
      panel.className = "pv-original-controls";
      panel.setAttribute("role", "group");
      panel.setAttribute("aria-label", "Photo variants and original downloads");
      panel.append(button(`View variants \xB7 ${stack.members.length}`, () => showStack(context.id)));
      for (const original of originals) {
        const url = new URL(original.url, window.location.origin);
        if (url.origin !== window.location.origin) continue;
        const link = document.createElement("a");
        link.href = url.href;
        link.download = original.name;
        link.textContent = original.isRaw ? `Download original RAW (${original.extension})` : `Download original (${original.extension})`;
        link.title = original.name;
        link.dataset.originalFileId = String(original.id);
        panel.appendChild(link);
      }
      if (panel.children.length) context.element.appendChild(panel);
    } catch (error) {
      if (error.name !== "AbortError") panel?.remove();
    }
  };
  const schedule = () => {
    if (!scheduled) {
      scheduled = true;
      requestAnimationFrame(update);
    }
  };
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["src", "srcset", "aria-hidden", "class"]
  });
  window.addEventListener("hashchange", schedule);
  document.addEventListener("photo-variants:changed", () => {
    current = null;
    schedule();
  });
  schedule();
}

// src/people-selection.js
var attached = /* @__PURE__ */ new WeakSet();
function currentPersonFileIds(instance) {
  return new Set((instance.faceFileIds || []).map(String));
}
function prunePersonSelection(instance) {
  const available = currentPersonFileIds(instance);
  const stale = Object.keys(instance.selection || {}).filter((id) => instance.selection[id] && !available.has(String(id)));
  if (stale.length) instance.onUncheckFiles(stale);
  return stale;
}
function attachPersonSelectionFix(instance) {
  if (instance?.$options?.name !== "FaceContent" || attached.has(instance) || typeof instance.handleMove !== "function" || typeof instance.onUncheckFiles !== "function" || typeof instance.$watch !== "function") return false;
  const original = instance.handleMove;
  instance.handleMove = function(faceName, fileIds) {
    prunePersonSelection(this);
    const available = currentPersonFileIds(this);
    const requested = [...new Set(fileIds.map(String))].filter((id) => available.has(id));
    if (!requested.length) {
      this.showMoveModal = false;
      return Promise.resolve();
    }
    return original.call(this, faceName, requested);
  };
  const stop = instance.$watch(() => instance.faceFileIds, () => prunePersonSelection(instance), { immediate: true });
  instance.$once("hook:beforeDestroy", stop);
  attached.add(instance);
  return true;
}

// src/people-layout.js
var patched = /* @__PURE__ */ new WeakSet();
var patchedInstances = /* @__PURE__ */ new WeakSet();
function uniquePhotoSections(sections) {
  let changed = false;
  const result = sections.map((section) => {
    const seen = /* @__PURE__ */ new Set();
    const items = section.items.filter((item) => {
      const id = String(item.id);
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (items.length === section.items.length) return section;
    changed = true;
    return { ...section, items };
  });
  return changed ? result : sections;
}
function patchTiledLayout(options) {
  if (options?.name !== "TiledLayout" || typeof options.computed?.tiledSections !== "function") return false;
  if (patched.has(options)) return true;
  const original = options.computed.tiledSections;
  options.computed.tiledSections = function() {
    const sections = uniquePhotoSections(this.sections);
    if (sections === this.sections) return original.call(this);
    return original.call({ sections, containerWidth: this.containerWidth, baseHeight: this.baseHeight });
  };
  patched.add(options);
  return true;
}
async function startPeopleLayoutFix() {
  try {
    const config = loadState("photo_variants", "photos-layout-compat", null);
    if (config?.version !== "8.0.0" || !/^fileFetcher-[\w-]+\.chunk\.mjs$/.test(config.chunk)) return;
    const { T: layout } = await import(
      /* @vite-ignore */
      generateFilePath("photos", "", `js/${config.chunk}`)
    );
    if (!patchTiledLayout(layout)) return;
    for (const ctor of Object.values(layout._Ctor || {})) patchTiledLayout(ctor.options);
    const scan = () => {
      for (const element of document.querySelectorAll(".face")) attachPersonSelectionFix(element.__vue__);
      for (const element of document.querySelectorAll(".tiled-container")) {
        const instance = element.__vue__;
        if (!instance || patchedInstances.has(instance) || !patchTiledLayout(instance.$options)) continue;
        const watcher = instance._computedWatchers?.tiledSections;
        if (!watcher) continue;
        watcher.getter = instance.$options.computed.tiledSections;
        watcher.update();
        instance.$forceUpdate();
        patchedInstances.add(instance);
      }
    };
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
    scan();
  } catch {
    console.warn("Photo Variants: Photos layout compatibility adapter unavailable");
  }
}

// src/bootstrap.js
registerDavProperty("nc:hidden");
registerDavProperty("nc:photo-variants-prefer-edited");
startOriginalControls();
void startPeopleLayoutFix();
/*! For license information please see bootstrap.mjs.LEGAL.txt */
