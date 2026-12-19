import React, { useEffect, useRef, useState } from "react";
import {
  familyCategoryOptions,
  genderOptions,
  occupationOptions,
} from "../shared/eligibility.js";
import { indianRegions } from "../shared/regions.js";

const applicationStatusOptions = [
  { value: "planned", label: "Planning to apply" },
  { value: "submitted", label: "Submitted" },
  { value: "in_review", label: "Under review" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
];

const emptyApplicationDraft = {
  schemeId: "",
  reference: "",
  applicationDate: "",
  reminderDate: "",
  documentChecklist: [],
  notes: "",
  status: "planned",
};

function getLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDateOnly(value) {
  if (!value) return "";
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day).toLocaleDateString();
}

const emptyEligibilityProfile = {
  age: "",
  annualFamilyIncome: "",
  stateCode: "",
  district: "",
  occupation: "",
  gender: "",
  familyCategory: "",
};

const emptyEligibilityCriteria = {
  minAge: null,
  maxAge: null,
  minAnnualIncome: null,
  maxAnnualIncome: null,
  states: [],
  districts: [],
  occupations: [],
  genders: [],
  familyCategories: [],
};

const emptyAdminSchemeDraft = {
  title: "",
  category: "",
  audience: "",
  keywords: "",
  description: "",
  url: "",
  icon: "",
  scope: "central",
  stateCode: "",
  eligibilitySourceUrl: "",
  lastVerifiedAt: "",
  validUntil: "",
  lifecycleStatus: "unverified",
  eligibilityCriteria: emptyEligibilityCriteria,
};

const regionNames = new Map(indianRegions.map((region) => [region.code, region.name]));
const lifecycleLabels = {
  active: "Active",
  unverified: "Needs verification",
  expired: "Expired",
  discontinued: "Discontinued",
};

const eligibilityOptionIcons = {
  farmer: "🌾",
  healthcare: "🏥",
  housing: "🏠",
  lpg: "🔥",
  solar: "☀️",
  student: "🎓",
  artisan: "🧵",
  business: "🏪",
  financialSecurity: "🏦",
  streetVendor: "🛍️",
  women: "👩",
  girlChild: "👧",
  senior: "👴",
  unorganizedWorker: "👷",
  ruralHousehold: "🌱",
  jobSeeker: "💼",
  energyEfficient: "💡",
};

const indianLanguages = [
  { code: "en", name: "English", nativeName: "English" },
  { code: "as", name: "Assamese", nativeName: "অসমীয়া" },
  { code: "bn", name: "Bengali", nativeName: "বাংলা" },
  { code: "brx", name: "Bodo", nativeName: "बोड़ो" },
  { code: "doi", name: "Dogri", nativeName: "डोगरी" },
  { code: "gu", name: "Gujarati", nativeName: "ગુજરાતી" },
  { code: "hi", name: "Hindi", nativeName: "हिन्दी" },
  { code: "kn", name: "Kannada", nativeName: "ಕನ್ನಡ" },
  { code: "ks", name: "Kashmiri", nativeName: "कॉशुर" },
  { code: "kok", name: "Konkani", nativeName: "कोंकणी" },
  { code: "mai", name: "Maithili", nativeName: "मैथिली" },
  { code: "ml", name: "Malayalam", nativeName: "മലയാളം" },
  { code: "mni", name: "Manipuri", nativeName: "মৈতৈলোন্" },
  { code: "mr", name: "Marathi", nativeName: "मराठी" },
  { code: "ne", name: "Nepali", nativeName: "नेपाली" },
  { code: "or", name: "Odia", nativeName: "ଓଡ଼ିଆ" },
  { code: "pa", name: "Punjabi", nativeName: "ਪੰਜਾਬੀ" },
  { code: "sa", name: "Sanskrit", nativeName: "संस्कृतम्" },
  { code: "sat", name: "Santali", nativeName: "ᱥᱟᱱᱛᱟᱞᱤ" },
  { code: "sd", name: "Sindhi", nativeName: "سنڌي" },
  { code: "ta", name: "Tamil", nativeName: "தமிழ்" },
  { code: "te", name: "Telugu", nativeName: "తెలుగు" },
  { code: "ur", name: "Urdu", nativeName: "اردو" },
];

const googleTranslateLanguageCodes = {
  kok: "gom",
  mni: "mni-Mtei",
};

function getGoogleTranslateCode(languageCode) {
  return googleTranslateLanguageCodes[languageCode] || languageCode;
}

const schemePageSize = 24;

async function apiRequest(endpoint, options = {}) {
  const { body, headers, ...requestOptions } = options;
  const response = await fetch(endpoint, {
    credentials: "same-origin",
    ...requestOptions,
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });

  let payload;
  try {
    payload = response.status === 204 ? null : await response.json();
  } catch {
    throw new Error("The server returned an invalid response.");
  }
  if (!response.ok) {
    throw new Error(payload?.error || "The request could not be completed.");
  }
  return payload;
}

function App() {
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [regionFilter, setRegionFilter] = useState("all");
  const [selectedLanguage, setSelectedLanguage] = useState(() =>
    localStorage.getItem("jansuvidha-language") || "en",
  );
  const [schemes, setSchemes] = useState([]);
  const [allSchemes, setAllSchemes] = useState([]);
  const [schemeCategories, setSchemeCategories] = useState([]);
  const [schemeTotal, setSchemeTotal] = useState(0);
  const [schemeOffset, setSchemeOffset] = useState(0);
  const [catalogueVersion, setCatalogueVersion] = useState(0);
  const [schemesLoading, setSchemesLoading] = useState(true);
  const [eligibilityAudience, setEligibilityAudience] = useState("");
  const [eligibilityProfile, setEligibilityProfile] = useState(emptyEligibilityProfile);
  const [eligibilityOptions, setEligibilityOptions] = useState([]);
  const [eligibilityOptionsLoading, setEligibilityOptionsLoading] = useState(true);
  const [eligibilityOptionsError, setEligibilityOptionsError] = useState("");
  const [eligibilityChecked, setEligibilityChecked] = useState(false);
  const [eligibilityError, setEligibilityError] = useState("");
  const [suggestedSchemes, setSuggestedSchemes] = useState([]);
  const [eligibilityBusy, setEligibilityBusy] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [authMode, setAuthMode] = useState(null);
  const authDialogRef = useRef(null);
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [loginMethod, setLoginMethod] = useState("email");
  const [password, setPassword] = useState("");
  const [currentUser, setCurrentUser] = useState(null);
  const [savedSchemes, setSavedSchemes] = useState([]);
  const [applications, setApplications] = useState([]);
  const [applicationDraft, setApplicationDraft] = useState(emptyApplicationDraft);
  const [applicationDocumentDrafts, setApplicationDocumentDrafts] = useState({});
  const [applicationError, setApplicationError] = useState("");
  const [applicationBusy, setApplicationBusy] = useState(false);
  const [applicationUpdating, setApplicationUpdating] = useState(false);
  const [today, setToday] = useState(() => getLocalDateString());
  const [adminSchemes, setAdminSchemes] = useState([]);
  const [adminDraft, setAdminDraft] = useState(emptyAdminSchemeDraft);
  const [editingSchemeId, setEditingSchemeId] = useState(null);
  const [adminError, setAdminError] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [profileDraft, setProfileDraft] = useState({
    phone: "",
    state: "",
    district: "",
  });
  const [authError, setAuthError] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [apiError, setApiError] = useState("");
  const [profileError, setProfileError] = useState("");
  const [profileSaved, setProfileSaved] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [feedbackDraft, setFeedbackDraft] = useState({
    name: "",
    email: "",
    category: "suggestion",
    message: "",
  });
  const [feedbackError, setFeedbackError] = useState("");
  const [feedbackSent, setFeedbackSent] = useState(false);
  const [feedbackBusy, setFeedbackBusy] = useState(false);

  useEffect(() => {
    document.documentElement.lang = selectedLanguage;
  }, [selectedLanguage]);

  useEffect(() => {
    const timer = window.setInterval(() => setToday(getLocalDateString()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    apiRequest("/api/eligibility/options")
      .then(({ options }) => {
        if (active) {
          setEligibilityOptions(options);
          setEligibilityOptionsError("");
        }
      })
      .catch((error) => {
        if (active) {
          setEligibilityOptionsError(error.message);
          setApiError(error.message);
        }
      })
      .finally(() => {
        if (active) setEligibilityOptionsLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    window.googleTranslateElementInit = () => {
      if (!window.google?.translate?.TranslateElement) return;
      new window.google.translate.TranslateElement(
        {
          pageLanguage: "en",
          autoDisplay: false,
        },
        "google_translate_element",
      );
    };

    if (!document.querySelector('script[src*="translate.google.com"]')) {
      const script = document.createElement("script");
      script.src =
        "https://translate.google.com/translate_a/element.js?cb=googleTranslateElementInit";
      script.async = true;
      document.body.appendChild(script);
    }
  }, []);

  useEffect(() => {
    let attempts = 0;
    const applySavedLanguage = () => {
      const translateWidget = document.querySelector(".goog-te-combo");
      if (translateWidget) {
        const googleLanguageCode = getGoogleTranslateCode(selectedLanguage);
        if (translateWidget.value !== googleLanguageCode) {
          translateWidget.value = googleLanguageCode;
          translateWidget.dispatchEvent(new Event("change", { bubbles: true }));
        }
        return true;
      }
      return false;
    };

    if (applySavedLanguage()) return undefined;
    const interval = window.setInterval(() => {
      attempts += 1;
      if (applySavedLanguage() || attempts >= 40) {
        window.clearInterval(interval);
      }
    }, 250);

    return () => window.clearInterval(interval);
  }, [selectedLanguage]);

  useEffect(() => {
    let active = true;
    const params = new URLSearchParams({ limit: "200" });
    if (regionFilter !== "all") params.set("region", regionFilter);
    apiRequest(`/api/schemes?${params}`)
      .then(({ schemes: catalogue, categories }) => {
        if (!active) return;
        setAllSchemes(catalogue);
        setSchemeCategories(categories);
      })
      .catch((error) => {
        if (active) setApiError(error.message);
      });

    return () => {
      active = false;
    };
  }, [catalogueVersion, regionFilter]);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      const params = new URLSearchParams({
        limit: String(schemePageSize),
        offset: String(schemeOffset),
      });
      if (search.trim()) params.set("q", search.trim());
      if (categoryFilter !== "all") params.set("category", categoryFilter);
      if (regionFilter !== "all") params.set("region", regionFilter);
      apiRequest(`/api/schemes?${params}`, { signal: controller.signal })
        .then(({ schemes: results, total, categories }) => {
          if (!active) return;
          setSchemes(results);
          setSchemeTotal(total);
          setSchemeCategories(categories);
          setApiError("");
        })
        .catch((error) => {
          if (active && error.name !== "AbortError") setApiError(error.message);
        })
        .finally(() => {
          if (active) setSchemesLoading(false);
        });
    }, 120);

    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [search, categoryFilter, regionFilter, schemeOffset, catalogueVersion]);

  useEffect(() => {
    let active = true;
    apiRequest("/api/auth/me")
      .then(({ user }) => {
        if (!active) return;
        setCurrentUser(user);
        if (user) setProfileDraft(user.profile);
      })
      .catch((error) => {
        if (active) {
          setApiError(
            error instanceof TypeError
              ? "Could not connect to the backend. Start the app with npm run dev."
              : error.message,
          );
        }
      })
      .finally(() => {
        if (active) setAuthLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!currentUser) {
      setSavedSchemes([]);
      setApplications([]);
      setApplicationDocumentDrafts({});
      setAdminSchemes([]);
      return undefined;
    }

    let active = true;
    const requests = [
      apiRequest("/api/saved-schemes").then(({ schemes: saved }) => {
        if (active) setSavedSchemes(saved);
      }),
      apiRequest("/api/applications").then(({ applications: items }) => {
        if (active) setApplications(items);
      }),
    ];
    if (currentUser.role === "admin") {
      requests.push(
        apiRequest("/api/admin/schemes").then(({ schemes: managed }) => {
          if (active) setAdminSchemes(managed);
        }),
      );
    }
    Promise.all(requests).catch((error) => {
      if (active) setApiError(error.message);
    });

    return () => {
      active = false;
    };
  }, [currentUser?.id, currentUser?.role]);

  useEffect(() => {
    if (currentUser) {
      document.getElementById("profile")?.scrollIntoView({ behavior: "smooth" });
    }
  }, [currentUser?.id]);

  useEffect(() => {
    if (!authMode) return undefined;

    function closeOnEscape(event) {
      if (event.key === "Escape") {
        if (!authBusy) setAuthMode(null);
        return;
      }
      if (event.key !== "Tab") return;

      const dialog = authDialogRef.current;
      const focusable = dialog?.querySelectorAll(
        'button:not([disabled]), input:not([disabled])',
      );
      if (!focusable?.length) return;

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!dialog.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }

    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [authMode, authBusy]);

  const savedSchemeIds = new Set(savedSchemes.map((scheme) => scheme.id));
  const dueReminders = applications
    .filter((application) => application.reminderDate && application.reminderDate <= today)
    .sort((left, right) => left.reminderDate.localeCompare(right.reminderDate));

  const normalizedSearch = search.trim().toLowerCase();
  const categoryGroupedSchemes = allSchemes
    .filter((scheme) => categoryFilter === "all" || scheme.category === categoryFilter)
    .filter((scheme) => {
      if (!normalizedSearch) return true;
      return [scheme.title, scheme.category, scheme.keywords, scheme.description]
        .filter(Boolean)
        .some((value) => value.toLowerCase().includes(normalizedSearch));
    })
    .reduce((groups, scheme) => {
      const category = scheme.category || "Other";
      if (!groups.has(category)) groups.set(category, []);
      groups.get(category).push(scheme);
      return groups;
    }, new Map());

  function openAuth(mode) {
    setAuthMode(mode);
    setFullName("");
    setEmail("");
    setPhone("");
    setLoginMethod("email");
    setPassword("");
    setAuthError("");
    setMenuOpen(false);
  }

  function handleSearch(event) {
    event.preventDefault();
    document.getElementById("schemes")?.scrollIntoView({ behavior: "smooth" });
  }

  async function handleEligibilityCheck(event) {
    event.preventDefault();
    setEligibilityBusy(true);
    setEligibilityChecked(false);
    setEligibilityError("");
    try {
      const { schemes: matches } = await apiRequest("/api/eligibility/matches", {
        method: "POST",
        body: {
          audience: eligibilityAudience,
          profile: {
            age: Number(eligibilityProfile.age),
            annualFamilyIncome: Number(eligibilityProfile.annualFamilyIncome),
            stateCode: eligibilityProfile.stateCode,
            district: eligibilityProfile.district.trim(),
            occupation: eligibilityProfile.occupation,
            gender: eligibilityProfile.gender,
            familyCategory: eligibilityProfile.familyCategory,
          },
        },
      });
      setSuggestedSchemes(matches);
      setEligibilityChecked(true);
    } catch (error) {
      setEligibilityError(error.message);
    } finally {
      setEligibilityBusy(false);
    }
  }

  async function toggleSavedScheme(scheme) {
    if (!currentUser) {
      openAuth("login");
      return;
    }

    setApiError("");
    try {
      if (savedSchemeIds.has(scheme.id)) {
        await apiRequest(`/api/saved-schemes/${encodeURIComponent(scheme.id)}`, {
          method: "DELETE",
        });
        setSavedSchemes((saved) => saved.filter((item) => item.id !== scheme.id));
      } else {
        await apiRequest("/api/saved-schemes", {
          method: "POST",
          body: { schemeId: scheme.id },
        });
        setSavedSchemes((saved) => [{ ...scheme, savedAt: new Date().toISOString() }, ...saved]);
      }
    } catch (error) {
      setApiError(error.message);
    }
  }

  async function handleApplicationSubmit(event) {
    event.preventDefault();
    setApplicationError("");
    setApplicationBusy(true);
    try {
      const { application } = await apiRequest("/api/applications", {
        method: "POST",
        body: applicationDraft,
      });
      setApplications((items) => [application, ...items]);
      setApplicationDraft(emptyApplicationDraft);
    } catch (error) {
      setApplicationError(error.message);
    } finally {
      setApplicationBusy(false);
    }
  }

  async function updateApplication(application, changes) {
    setApplicationError("");
    setApplicationUpdating(true);
    try {
      const { application: updated } = await apiRequest(
        `/api/applications/${application.id}`,
        { method: "PATCH", body: changes },
      );
      setApplications((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
      return updated;
    } catch (error) {
      setApplicationError(error.message);
      return null;
    } finally {
      setApplicationUpdating(false);
    }
  }

  async function addApplicationDocument(application) {
    const name = (applicationDocumentDrafts[application.id] || "").trim();
    if (!name || applicationUpdating) return;
    if (application.documentChecklist.length >= 50) {
      setApplicationError("A checklist can contain up to 50 documents.");
      return;
    }

    const updated = await updateApplication(application, {
      documentChecklist: [
        ...application.documentChecklist,
        { name, completed: false },
      ],
    });
    if (updated) {
      setApplicationDocumentDrafts((drafts) => ({
        ...drafts,
        [application.id]: "",
      }));
    }
  }

  async function deleteApplication(applicationId) {
    setApplicationError("");
    try {
      await apiRequest(`/api/applications/${applicationId}`, { method: "DELETE" });
      setApplications((items) => items.filter((item) => item.id !== applicationId));
      setApplicationDocumentDrafts((drafts) => {
        const nextDrafts = { ...drafts };
        delete nextDrafts[applicationId];
        return nextDrafts;
      });
    } catch (error) {
      setApplicationError(error.message);
    }
  }

  function updateAdminEligibilityCriteria(field, value) {
    setAdminDraft((draft) => ({
      ...draft,
      eligibilityCriteria: {
        ...draft.eligibilityCriteria,
        [field]: value,
      },
    }));
  }

  function toggleAdminEligibilityCriteriaValue(field, value, checked) {
    const currentValues = adminDraft.eligibilityCriteria[field] || [];
    const values = checked
      ? [...currentValues, value]
      : currentValues.filter((item) => item !== value);
    updateAdminEligibilityCriteria(field, values);
  }

  async function handleAdminSubmit(event) {
    event.preventDefault();
    setAdminError("");
    setAdminBusy(true);
    try {
      const endpoint = editingSchemeId
        ? `/api/admin/schemes/${encodeURIComponent(editingSchemeId)}`
        : "/api/admin/schemes";
      const { scheme } = await apiRequest(endpoint, {
        method: editingSchemeId ? "PATCH" : "POST",
        body: adminDraft,
      });
      setAdminSchemes((items) => {
        const exists = items.some((item) => item.id === scheme.id);
        return exists
          ? items.map((item) => (item.id === scheme.id ? scheme : item))
          : [...items, scheme].sort((a, b) => a.title.localeCompare(b.title));
      });
      setAdminDraft(emptyAdminSchemeDraft);
      setEditingSchemeId(null);
      setCatalogueVersion((version) => version + 1);
    } catch (error) {
      setAdminError(error.message);
    } finally {
      setAdminBusy(false);
    }
  }

  function editAdminScheme(scheme) {
    setEditingSchemeId(scheme.id);
    setAdminDraft({
      title: scheme.title,
      category: scheme.category,
      audience: scheme.audience,
      keywords: scheme.keywords,
      description: scheme.description,
      url: scheme.url,
      icon: scheme.icon,
      scope: scheme.scope,
      stateCode: scheme.stateCode,
      eligibilitySourceUrl: scheme.eligibilitySourceUrl,
      lastVerifiedAt: scheme.lastVerifiedAt,
      validUntil: scheme.validUntil,
      lifecycleStatus: scheme.lifecycleStatus,
      eligibilityCriteria: scheme.eligibilityCriteria || emptyEligibilityCriteria,
    });
    setAdminError("");
  }

  async function toggleAdminScheme(scheme) {
    setAdminError("");
    try {
      const { scheme: updated } = await apiRequest(
        `/api/admin/schemes/${encodeURIComponent(scheme.id)}`,
        { method: "PATCH", body: { active: !scheme.active } },
      );
      setAdminSchemes((items) =>
        items.map((item) => (item.id === updated.id ? updated : item)),
      );
      setCatalogueVersion((version) => version + 1);
    } catch (error) {
      setAdminError(error.message);
    }
  }

  async function handleAuthSubmit(event) {
    event.preventDefault();
    setAuthError("");
    setAuthBusy(true);
    try {
      const endpoint =
        authMode === "register" ? "/api/auth/register" : "/api/auth/login";
      const body =
        authMode === "register"
          ? { name: fullName, email, phone, password }
          : loginMethod === "phone"
            ? { phone, password }
            : { email, password };
      const { user } = await apiRequest(endpoint, { method: "POST", body });
      setCurrentUser(user);
      setProfileDraft(user.profile);
      setPassword("");
      setAuthMode(null);
      setApiError("");
    } catch (error) {
      setAuthError(error.message);
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleProfileSave(event) {
    event.preventDefault();
    setProfileError("");
    setProfileSaved(false);
    setProfileBusy(true);
    try {
      const { user } = await apiRequest("/api/profile", {
        method: "PATCH",
        body: profileDraft,
      });
      setCurrentUser(user);
      setProfileDraft(user.profile);
      setProfileSaved(true);
    } catch (error) {
      setProfileError(error.message);
    } finally {
      setProfileBusy(false);
    }
  }

  async function handleLogout() {
    try {
      await apiRequest("/api/auth/logout", { method: "POST" });
      setCurrentUser(null);
      setProfileDraft({ phone: "", state: "", district: "" });
      setApplicationDraft(emptyApplicationDraft);
      setApiError("");
    } catch (error) {
      setApiError(error.message);
    }
  }

  function updateProfileField(event) {
    setProfileSaved(false);
    setProfileDraft((profile) => ({
      ...profile,
      [event.target.name]: event.target.value,
    }));
  }

  function handleLanguageChange(event) {
    const languageCode = event.target.value;
    setSelectedLanguage(languageCode);
    localStorage.setItem("jansuvidha-language", languageCode);

    const translateWidget = document.querySelector(".goog-te-combo");
    if (translateWidget) {
      translateWidget.value = getGoogleTranslateCode(languageCode);
      translateWidget.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }
  async function handleFeedbackSubmit(event) {
    event.preventDefault();
    setFeedbackError("");
    setFeedbackSent(false);
    setFeedbackBusy(true);
    try {
      await apiRequest("/api/feedback", {
        method: "POST",
        body: feedbackDraft,
      });
      setFeedbackDraft({ name: "", email: "", category: "suggestion", message: "" });
      setFeedbackSent(true);
    } catch (error) {
      setFeedbackError(error.message);
    } finally {
      setFeedbackBusy(false);
    }
  }

  return (
    <>
      <div className="utility-bar">
        <div className="utility-content">
          <span>Independent scheme information · Verify details on official portals</span>
          <div
  id="google_translate_element"
  style={{ position: "absolute", left: "-9999px" }}
/>
          <div className="utility-actions">
            <a href="#main-content">Skip to main content</a>
          </div>
        </div>
      </div>
      <header className="navbar">
        <div className="logo">
          <span className="logo-icon">JS</span>
          <div>
            <h2>JanSuvidha</h2>
            <small>CITIZEN SCHEME INFORMATION</small>
          </div>
        </div>

        <label className="language-picker navbar-language">
          <span className="language-label">Language</span>
          <select
            aria-label="Select language"
            value={selectedLanguage}
            onChange={handleLanguageChange}
          >
            {indianLanguages.map((language) => (
              <option key={language.code} value={language.code}>
                {language.nativeName} — {language.name}
              </option>
            ))}
          </select>
        </label>
        <div id="google_translate_element" style={{ display: "none" }}></div>

        <button
          className="hamburger"
          type="button"
          aria-label={menuOpen ? "Close navigation menu" : "Open navigation menu"}
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((isOpen) => !isOpen)}
        >
          ☰
        </button>

        <nav className={menuOpen ? "active" : ""} aria-label="Main navigation">
          <a href="#home" onClick={() => setMenuOpen(false)}>Home</a>
          <a href="#schemes" onClick={() => setMenuOpen(false)}>Schemes</a>
          <a
            href="#eligibility-checker"
            onClick={() => {
              setMenuOpen(false);
            }}
          >
            Eligibility
          </a>
          {currentUser && (
            <a href="#account-tools" onClick={() => setMenuOpen(false)}>My dashboard</a>
          )}
          {currentUser?.role === "admin" && (
            <a href="#admin" onClick={() => setMenuOpen(false)}>Admin</a>
          )}
          <a href="#feedback" onClick={() => setMenuOpen(false)}>Feedback</a>
          <a href="#about" onClick={() => setMenuOpen(false)}>About Us</a>
        </nav>

        <div className={`nav-buttons${menuOpen ? " active" : ""}`}>
          {currentUser ? (
            <>
              <button
                className="login-btn"
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  document.getElementById("profile")?.scrollIntoView({ behavior: "smooth" });
                }}
              >
                My Profile
              </button>
              <button className="register-btn" type="button" onClick={handleLogout}>
                Logout
              </button>
            </>
          ) : (
            <>
              <button
                className="login-btn"
                type="button"
                disabled={authLoading}
                onClick={() => openAuth("login")}
              >
                Login
              </button>
              <button
                className="register-btn"
                type="button"
                disabled={authLoading}
                onClick={() => openAuth("register")}
              >
                Register
              </button>
            </>
          )}
        </div>
      </header>

      <main id="main-content" tabIndex="-1">
        {apiError && (
          <p className="api-error" role="alert">
            {apiError}
          </p>
        )}

        {currentUser && (
          <>
            <section className="profile-section" id="profile" aria-labelledby="profile-title">
              <div className="profile-summary">
                <span className="profile-kicker">YOUR ACCOUNT</span>
                <h2 id="profile-title">Welcome, {currentUser.name}</h2>
                <p>Your profile is saved in your local database.</p>
                <div className="profile-identity">
                  <span>{currentUser.email}</span>
                  <span>
                    Member since {new Date(currentUser.createdAt).toLocaleDateString()}
                  </span>
                </div>
              </div>
              <form className="profile-form" onSubmit={handleProfileSave}>
                <h3>Personal details</h3>
                <label>
                  Phone number
                  <input
                    type="tel"
                    name="phone"
                    autoComplete="tel"
                    value={profileDraft.phone}
                    onChange={updateProfileField}
                    maxLength={20}
                  />
                </label>
                <div className="profile-form-row">
                  <label>
                    State
                    <input
                      type="text"
                      name="state"
                      autoComplete="address-level1"
                      value={profileDraft.state}
                      onChange={updateProfileField}
                      maxLength={100}
                    />
                  </label>
                  <label>
                    District
                    <input
                      type="text"
                      name="district"
                      autoComplete="address-level2"
                      value={profileDraft.district}
                      onChange={updateProfileField}
                      maxLength={100}
                    />
                  </label>
                </div>
                {profileError && <p className="form-message error" role="alert">{profileError}</p>}
                {profileSaved && <p className="form-message success" role="status">Profile updated.</p>}
                <button className="profile-save" type="submit" disabled={profileBusy}>
                  {profileBusy ? "Saving..." : "Save profile"}
                </button>
              </form>
            </section>

            <section className="account-workspace" id="account-tools">
              <div className="workspace-heading">
                <span>YOUR DASHBOARD</span>
                <h2>Saved schemes</h2>
                <p>Keep useful schemes together for quick access later.</p>
              </div>
              {savedSchemes.length ? (
                <div className="scheme-grid">
                  {savedSchemes.map((scheme) => (
                    <article className="scheme-card" key={scheme.id}>
                      <div className="scheme-card-top">
                        <div className="scheme-icon">{scheme.icon}</div>
                        <span className="scheme-level">{scheme.category}</span>
                      </div>
                      <h3>{scheme.title}</h3>
                      <p>{scheme.description}</p>
                      <a className="learn-more" href={scheme.url} target="_blank" rel="noopener noreferrer">
                        Official Website ↗
                      </a>
                      <button
                        className="save-scheme-button saved"
                        type="button"
                        onClick={() => toggleSavedScheme(scheme)}
                      >
                        Remove saved scheme
                      </button>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="account-empty">You have not saved any schemes yet. Use “Save scheme” on a scheme card.</p>
              )}
            </section>

            <section className="account-workspace tracker-workspace" id="applications">
              <div className="workspace-heading">
                <span>PERSONAL TRACKER</span>
                <h2>My application tracker</h2>
                <p>
                  Record your own progress and reference details. This tracker
                  does not submit applications or receive updates from government portals.
                </p>
              </div>
              {dueReminders.length > 0 && (
                <aside className="tracker-reminders" role="status" aria-live="polite">
                  <h3>Application reminders</h3>
                  {dueReminders.map((application) => (
                    <div className="tracker-reminder" key={application.id}>
                      <p>
                        <strong>{application.schemeTitle}</strong>
                        {" — reminder "}
                        {application.reminderDate < today ? "overdue since " : "due "}
                        {formatDateOnly(application.reminderDate)}
                      </p>
                      <button
                        className="text-button"
                        type="button"
                        disabled={applicationUpdating}
                        onClick={() => updateApplication(application, { reminderDate: "" })}
                      >
                        Dismiss reminder
                      </button>
                    </div>
                  ))}
                </aside>
              )}
              <form className="tracker-form" onSubmit={handleApplicationSubmit}>
                <label>
                  Scheme
                  <select
                    value={applicationDraft.schemeId}
                    onChange={(event) =>
                      setApplicationDraft((draft) => ({ ...draft, schemeId: event.target.value }))
                    }
                    required
                  >
                    <option value="" disabled>Select a scheme</option>
                    {allSchemes.map((scheme) => (
                      <option key={scheme.id} value={scheme.id}>{scheme.title}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Application/reference number (optional)
                  <input
                    value={applicationDraft.reference}
                    maxLength={120}
                    onChange={(event) =>
                      setApplicationDraft((draft) => ({ ...draft, reference: event.target.value }))
                    }
                  />
                </label>
                <label>
                  Application date (optional)
                  <input
                    type="date"
                    value={applicationDraft.applicationDate}
                    onChange={(event) =>
                      setApplicationDraft((draft) => ({
                        ...draft,
                        applicationDate: event.target.value,
                      }))
                    }
                  />
                </label>
                <label>
                  Reminder date (optional)
                  <input
                    type="date"
                    value={applicationDraft.reminderDate}
                    onChange={(event) =>
                      setApplicationDraft((draft) => ({
                        ...draft,
                        reminderDate: event.target.value,
                      }))
                    }
                  />
                </label>
                <p className="tracker-help">
                  Reminders appear in your tracker when due while you are signed in.
                </p>
                <label>
                  Current status
                  <select
                    value={applicationDraft.status}
                    onChange={(event) =>
                      setApplicationDraft((draft) => ({ ...draft, status: event.target.value }))
                    }
                  >
                    {applicationStatusOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
                <label className="tracker-notes">
                  Personal notes (optional)
                  <textarea
                    value={applicationDraft.notes}
                    maxLength={500}
                    rows={3}
                    onChange={(event) =>
                      setApplicationDraft((draft) => ({ ...draft, notes: event.target.value }))
                    }
                  />
                </label>
                {applicationError && <p className="form-message error" role="alert">{applicationError}</p>}
                <button className="profile-save" type="submit" disabled={applicationBusy || !allSchemes.length}>
                  {applicationBusy ? "Saving..." : "Add tracker entry"}
                </button>
              </form>
              <div className="application-list">
                {applications.length ? applications.map((application) => (
                  <article className="application-item" key={application.id}>
                    <div className="application-info">
                      <h3>{application.schemeIcon} {application.schemeTitle}</h3>
                      {application.reference && <p>Reference: {application.reference}</p>}
                      {application.applicationDate && (
                        <p>Application date: {formatDateOnly(application.applicationDate)}</p>
                      )}
                      {application.notes && <p>{application.notes}</p>}
                      <small>Updated {new Date(application.updatedAt).toLocaleDateString()}</small>
                      <label className="application-reminder-control">
                        Reminder date
                        <input
                          type="date"
                          value={application.reminderDate}
                          disabled={applicationUpdating}
                          onChange={(event) =>
                            updateApplication(application, { reminderDate: event.target.value })
                          }
                        />
                      </label>
                      <div className="application-documents">
                        <h4>Document checklist</h4>
                        <p className="tracker-help">
                          Personal reminders only; document requirements vary by scheme.
                        </p>
                        {application.documentChecklist.length ? (
                          <ul>
                            {application.documentChecklist.map((document, documentIndex) => (
                              <li key={`${document.name}-${documentIndex}`}>
                                <label>
                                  <input
                                    type="checkbox"
                                    checked={document.completed}
                                    disabled={applicationUpdating}
                                    onChange={(event) =>
                                      updateApplication(application, {
                                        documentChecklist: application.documentChecklist.map(
                                          (item, index) => index === documentIndex
                                            ? { ...item, completed: event.target.checked }
                                            : item,
                                        ),
                                      })
                                    }
                                  />
                                  <span>{document.name}</span>
                                </label>
                                <button
                                  className="text-button"
                                  type="button"
                                  disabled={applicationUpdating}
                                  aria-label={`Remove ${document.name} from checklist`}
                                  onClick={() =>
                                    updateApplication(application, {
                                      documentChecklist: application.documentChecklist.filter(
                                        (_, index) => index !== documentIndex,
                                      ),
                                    })
                                  }
                                >
                                  Remove
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="account-empty">No documents added yet.</p>
                        )}
                        <div className="application-document-add">
                          <input
                            type="text"
                            value={applicationDocumentDrafts[application.id] || ""}
                            maxLength={120}
                            aria-label={`New document for ${application.schemeTitle}`}
                            placeholder="Add a document to track"
                            onChange={(event) =>
                              setApplicationDocumentDrafts((drafts) => ({
                                ...drafts,
                                [application.id]: event.target.value,
                              }))
                            }
                          />
                          <button
                            className="text-button"
                            type="button"
                            disabled={
                              applicationUpdating ||
                              !(applicationDocumentDrafts[application.id] || "").trim()
                            }
                            onClick={() => addApplicationDocument(application)}
                          >
                            Add document
                          </button>
                        </div>
                      </div>
                      <div className="application-timeline">
                        <h4>Status timeline</h4>
                        <ol>
                          {application.statusTimeline.map((entry, index) => (
                            <li key={`${entry.changedAt}-${index}`}>
                              <strong>
                                {applicationStatusOptions.find(
                                  (option) => option.value === entry.status,
                                )?.label || entry.status}
                              </strong>
                              <time dateTime={entry.changedAt}>
                                {new Date(entry.changedAt).toLocaleString()}
                              </time>
                            </li>
                          ))}
                        </ol>
                      </div>
                    </div>
                    <label>
                      Your status
                      <select
                        value={application.status}
                        disabled={applicationUpdating}
                        onChange={(event) =>
                          updateApplication(application, { status: event.target.value })
                        }
                      >
                        {applicationStatusOptions.map((option) => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    </label>
                    <button
                      className="text-button"
                      type="button"
                      disabled={applicationUpdating}
                      onClick={() => deleteApplication(application.id)}
                    >
                      Remove entry
                    </button>
                  </article>
                )) : (
                  <p className="account-empty">No tracker entries yet.</p>
                )}
              </div>
            </section>

            {currentUser.role === "admin" && (
              <section className="admin-workspace" id="admin">
                <div className="workspace-heading">
                  <span>ADMINISTRATION</span>
                  <h2>Manage scheme catalogue</h2>
                  <p>Changes are stored in the local database. Archived schemes remain available in existing tracker history.</p>
                </div>
                <form className="admin-scheme-form" onSubmit={handleAdminSubmit}>
                  <h3>{editingSchemeId ? "Edit scheme" : "Add a scheme"}</h3>
                  <label>
                    Scheme title
                    <input
                      value={adminDraft.title}
                      minLength={2}
                      maxLength={160}
                      onChange={(event) => setAdminDraft((draft) => ({ ...draft, title: event.target.value }))}
                      required
                    />
                  </label>
                  <div className="admin-form-row">
                    <label>
                      Category
                      <input
                        value={adminDraft.category}
                        maxLength={100}
                        onChange={(event) => setAdminDraft((draft) => ({ ...draft, category: event.target.value }))}
                        required
                      />
                    </label>
                    <label>
                      Audience key (optional)
                      <input
                        value={adminDraft.audience}
                        maxLength={100}
                        onChange={(event) => setAdminDraft((draft) => ({ ...draft, audience: event.target.value }))}
                      />
                    </label>
                  </div>
                  <div className="admin-form-row">
                    <label>
                      Jurisdiction
                      <select
                        value={adminDraft.scope}
                        onChange={(event) =>
                          setAdminDraft((draft) => ({
                            ...draft,
                            scope: event.target.value,
                            stateCode: event.target.value === "central" ? "" : draft.stateCode,
                          }))
                        }
                      >
                        <option value="central">Central / all India</option>
                        <option value="state">State / Union Territory</option>
                      </select>
                    </label>
                    {adminDraft.scope === "state" && (
                      <label>
                        State / Union Territory
                        <select
                          value={adminDraft.stateCode}
                          onChange={(event) =>
                            setAdminDraft((draft) => ({ ...draft, stateCode: event.target.value }))
                          }
                          required
                        >
                          <option value="" disabled>Choose a region</option>
                          {indianRegions.map((region) => (
                            <option key={region.code} value={region.code}>
                              {region.name} ({region.type})
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  <label>
                    Keywords (optional)
                    <input
                      value={adminDraft.keywords}
                      maxLength={500}
                      onChange={(event) => setAdminDraft((draft) => ({ ...draft, keywords: event.target.value }))}
                    />
                  </label>
                  <label>
                    Official HTTPS URL
                    <input
                      type="url"
                      value={adminDraft.url}
                      maxLength={2048}
                      onChange={(event) =>
                        setAdminDraft((draft) => ({
                          ...draft,
                          url: event.target.value,
                          eligibilitySourceUrl: draft.eligibilitySourceUrl || event.target.value,
                        }))
                      }
                      required
                    />
                  </label>
                  <label>
                    Official eligibility information source (HTTPS)
                    <input
                      type="url"
                      value={adminDraft.eligibilitySourceUrl}
                      maxLength={2048}
                      onChange={(event) =>
                        setAdminDraft((draft) => ({
                          ...draft,
                          eligibilitySourceUrl: event.target.value,
                        }))
                      }
                      required
                    />
                  </label>
                  <div className="admin-form-row">
                    <label>
                      Last verified date
                      <input
                        type="date"
                        value={adminDraft.lastVerifiedAt}
                        onChange={(event) =>
                          setAdminDraft((draft) => ({
                            ...draft,
                            lastVerifiedAt: event.target.value,
                          }))
                        }
                        required={adminDraft.lifecycleStatus !== "unverified"}
                      />
                    </label>
                    <label>
                      Valid through (optional)
                      <input
                        type="date"
                        value={adminDraft.validUntil}
                        onChange={(event) =>
                          setAdminDraft((draft) => ({
                            ...draft,
                            validUntil: event.target.value,
                          }))
                        }
                      />
                    </label>
                  </div>
                  <label>
                    Scheme status
                    <select
                      value={adminDraft.lifecycleStatus}
                      onChange={(event) =>
                        setAdminDraft((draft) => ({
                          ...draft,
                          lifecycleStatus: event.target.value,
                        }))
                      }
                    >
                      <option value="unverified">Needs verification</option>
                      <option value="active">Active (verified)</option>
                      <option value="expired">Expired</option>
                      <option value="discontinued">Discontinued</option>
                    </select>
                  </label>
                  <section className="admin-eligibility-criteria">
                    <h4>Eligibility criteria (only set rules verified from the official source)</h4>
                    <div className="admin-form-row">
                      <label>
                        Minimum age
                        <input
                          type="number"
                          min="0"
                          max="120"
                          step="1"
                          value={adminDraft.eligibilityCriteria.minAge ?? ""}
                          onChange={(event) =>
                            updateAdminEligibilityCriteria(
                              "minAge",
                              event.target.value === "" ? null : Number(event.target.value),
                            )
                          }
                        />
                      </label>
                      <label>
                        Maximum age
                        <input
                          type="number"
                          min="0"
                          max="120"
                          step="1"
                          value={adminDraft.eligibilityCriteria.maxAge ?? ""}
                          onChange={(event) =>
                            updateAdminEligibilityCriteria(
                              "maxAge",
                              event.target.value === "" ? null : Number(event.target.value),
                            )
                          }
                        />
                      </label>
                    </div>
                    <div className="admin-form-row">
                      <label>
                        Minimum annual family income (₹)
                        <input
                          type="number"
                          min="0"
                          max="1000000000"
                          step="1"
                          value={adminDraft.eligibilityCriteria.minAnnualIncome ?? ""}
                          onChange={(event) =>
                            updateAdminEligibilityCriteria(
                              "minAnnualIncome",
                              event.target.value === "" ? null : Number(event.target.value),
                            )
                          }
                        />
                      </label>
                      <label>
                        Maximum annual family income (₹)
                        <input
                          type="number"
                          min="0"
                          max="1000000000"
                          step="1"
                          value={adminDraft.eligibilityCriteria.maxAnnualIncome ?? ""}
                          onChange={(event) =>
                            updateAdminEligibilityCriteria(
                              "maxAnnualIncome",
                              event.target.value === "" ? null : Number(event.target.value),
                            )
                          }
                        />
                      </label>
                    </div>
                    <label>
                      Eligible districts (optional, comma separated)
                      <input
                        value={adminDraft.eligibilityCriteria.districts.join(", ")}
                        maxLength={1000}
                        placeholder="Example: New Delhi, South Delhi"
                        onChange={(event) =>
                          updateAdminEligibilityCriteria(
                            "districts",
                            event.target.value.split(",").map((district) => district.trim()).filter(Boolean),
                          )
                        }
                      />
                    </label>
                    <details className="criteria-editor">
                      <summary>Limit to specific States / UTs</summary>
                      <div className="criteria-choice-grid">
                        {indianRegions.map((region) => (
                          <label className="criteria-checkbox" key={region.code}>
                            <input
                              type="checkbox"
                              checked={adminDraft.eligibilityCriteria.states.includes(region.code)}
                              onChange={(event) =>
                                toggleAdminEligibilityCriteriaValue(
                                  "states",
                                  region.code,
                                  event.target.checked,
                                )
                              }
                            />
                            {region.name}
                          </label>
                        ))}
                      </div>
                    </details>
                    <details className="criteria-editor">
                      <summary>Limit by occupation</summary>
                      <div className="criteria-choice-grid">
                        {occupationOptions.map((option) => (
                          <label className="criteria-checkbox" key={option.value}>
                            <input
                              type="checkbox"
                              checked={adminDraft.eligibilityCriteria.occupations.includes(option.value)}
                              onChange={(event) =>
                                toggleAdminEligibilityCriteriaValue(
                                  "occupations",
                                  option.value,
                                  event.target.checked,
                                )
                              }
                            />
                            {option.label}
                          </label>
                        ))}
                      </div>
                    </details>
                    <details className="criteria-editor">
                      <summary>Limit by gender or family category</summary>
                      <div className="criteria-choice-grid">
                        {genderOptions
                          .filter((option) => option.value !== "preferNotToSay")
                          .map((option) => (
                            <label className="criteria-checkbox" key={option.value}>
                              <input
                                type="checkbox"
                                checked={adminDraft.eligibilityCriteria.genders.includes(option.value)}
                                onChange={(event) =>
                                  toggleAdminEligibilityCriteriaValue(
                                    "genders",
                                    option.value,
                                    event.target.checked,
                                  )
                                }
                              />
                              {option.label}
                            </label>
                          ))}
                        {familyCategoryOptions
                          .filter((option) => option.value !== "preferNotToSay")
                          .map((option) => (
                            <label className="criteria-checkbox" key={option.value}>
                              <input
                                type="checkbox"
                                checked={adminDraft.eligibilityCriteria.familyCategories.includes(option.value)}
                                onChange={(event) =>
                                  toggleAdminEligibilityCriteriaValue(
                                    "familyCategories",
                                    option.value,
                                    event.target.checked,
                                  )
                                }
                              />
                              Family: {option.label}
                            </label>
                          ))}
                      </div>
                    </details>
                  </section>
                  <label>
                    Short description
                    <textarea
                      value={adminDraft.description}
                      minLength={10}
                      maxLength={2000}
                      rows={4}
                      onChange={(event) => setAdminDraft((draft) => ({ ...draft, description: event.target.value }))}
                      required
                    />
                  </label>
                  <label>
                    Icon (optional)
                    <input
                      value={adminDraft.icon}
                      maxLength={20}
                      onChange={(event) => setAdminDraft((draft) => ({ ...draft, icon: event.target.value }))}
                    />
                  </label>
                  {adminError && <p className="form-message error" role="alert">{adminError}</p>}
                  <div className="admin-form-actions">
                    <button className="profile-save" type="submit" disabled={adminBusy}>
                      {adminBusy ? "Saving..." : editingSchemeId ? "Save changes" : "Add scheme"}
                    </button>
                    {editingSchemeId && (
                      <button
                        className="text-button"
                        type="button"
                        onClick={() => {
                          setEditingSchemeId(null);
                          setAdminDraft(emptyAdminSchemeDraft);
                        }}
                      >
                        Cancel edit
                      </button>
                    )}
                  </div>
                </form>
                <div className="admin-scheme-list">
                  {adminSchemes.map((scheme) => (
                    <article className="admin-scheme-row" key={scheme.id}>
                      <div>
                        <strong>{scheme.icon} {scheme.title}</strong>
                        <span>
                          {scheme.category} ·{" "}
                          {scheme.scope === "state"
                            ? regionNames.get(scheme.stateCode) || scheme.stateCode
                            : "Central"}{" "}
                          · {lifecycleLabels[scheme.lifecycleStatus] || "Needs verification"}
                          {scheme.active ? "" : " · Archived"}
                        </span>
                      </div>
                      <button className="text-button" type="button" onClick={() => editAdminScheme(scheme)}>
                        Edit
                      </button>
                      <button className="text-button" type="button" onClick={() => toggleAdminScheme(scheme)}>
                        {scheme.active ? "Archive" : "Restore"}
                      </button>
                    </article>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        <section className="hero" id="home">
          <div className="hero-content">
            <span className="tag">PUBLIC SCHEME INFORMATION</span>
            <h1>
              Find support.
              <br />
              <span>Make informed choices.</span>
            </h1>
            <p>
              Discover government schemes, explore options that may fit your
              needs, and verify eligibility through official portals.
            </p>
            <div className="hero-buttons">
              <a href="#schemes" className="primary-btn">Explore Schemes →</a>
              <a href="#eligibility" className="secondary-btn">Check Eligibility</a>
            </div>
            <div className="hero-stats">
              <div><strong>Easy</strong><small>Scheme Discovery</small></div>
              <div><strong>Quick</strong><small>Scheme Finder</small></div>
              <div><strong>Official</strong><small>Scheme Portals</small></div>
            </div>
          </div>

          <div className="hero-card">
            <div className="card-icon">🏛️</div>
            <h3>Government services, made easier to explore</h3>
            <p>Use JanSuvidha to find information and continue on the official scheme website.</p>
            <div className="feature">01 &nbsp; Search schemes</div>
            <div className="feature">02 &nbsp; Review requirements</div>
            <div className="feature">03 &nbsp; Visit official portals</div>
          </div>
        </section>

        <section className="search-section" aria-labelledby="search-title">
          <h2 id="search-title">Find the Right Scheme for You</h2>
          <p>Search opportunities based on your requirements.</p>
          <form className="search-box" onSubmit={handleSearch}>
            <input
              type="search"
              aria-label="Search schemes"
              placeholder="Search schemes, categories, or keywords..."
              value={search}
              onChange={(event) => {
                setSchemeOffset(0);
                setSearch(event.target.value);
              }}
            />
            <button type="submit">Search →</button>
          </form>
        </section>

        <section className="schemes-section" id="schemes">
          <div className="section-heading">
            <span>EXPLORE OPPORTUNITIES</span>
            <h2>Popular Government Schemes</h2>
            <p>
              Browse a curated selection of central schemes and programmes.
              This catalogue is not exhaustive; confirm current eligibility and
              application details with the official scheme portal.
            </p>
          </div>
          <aside className="state-schemes-note" aria-labelledby="state-schemes-title">
            <div>
              <h3 id="state-schemes-title">Explore the full government directory</h3>
              <p>
                The official myScheme portal reports 4,700+ Central and
                State/UT schemes. Browse its live directory for more schemes
                and location-specific options.
              </p>
            </div>
            <a
              href="https://www.myscheme.gov.in/"
              target="_blank"
              rel="noopener noreferrer"
            >
              Explore myScheme ↗
            </a>
          </aside>
          <div className="scheme-controls">
            <label htmlFor="scheme-region">Browse State / UT</label>
            <select
              id="scheme-region"
              value={regionFilter}
              onChange={(event) => {
                setSchemeOffset(0);
                setCategoryFilter("all");
                setRegionFilter(event.target.value);
              }}
            >
              <option value="all">All India</option>
              {indianRegions.map((region) => (
                <option key={region.code} value={region.code}>
                  {region.name} ({region.type})
                </option>
              ))}
            </select>
            <label htmlFor="scheme-category">Browse category</label>
            <select
              id="scheme-category"
              value={categoryFilter}
              onChange={(event) => {
                setSchemeOffset(0);
                setCategoryFilter(event.target.value);
              }}
            >
              <option value="all">All folders</option>
              {schemeCategories.map((category) => (
                <option key={category} value={category}>{category}</option>
              ))}
            </select>
            <p className="scheme-result-count" aria-live="polite">
              {[...categoryGroupedSchemes.values()].reduce(
                (count, categorySchemes) => count + categorySchemes.length,
                0,
              )} listed schemes
            </p>
          </div>
          <p className="scheme-coverage-note">
            {regionFilter === "all"
              ? "State and UT scheme coverage is being expanded. Only schemes with official source details are listed; check myScheme for the full current directory."
              : `Showing Central schemes and verified ${regionNames.get(regionFilter)} schemes currently in this catalogue. State/UT coverage may be incomplete.`}
          </p>
          {schemesLoading && allSchemes.length === 0 ? (
            <p className="no-results">Loading schemes...</p>
          ) : categoryGroupedSchemes.size > 0 ? (
            categoryFilter === "all" ? (
              <div className="scheme-folder-grid" aria-label="Scheme categories">
                {[...categoryGroupedSchemes.entries()].map(([category, categorySchemes]) => (
                  <button
                    className="scheme-folder-card"
                    type="button"
                    key={category}
                    onClick={() => {
                      setSchemeOffset(0);
                      setCategoryFilter(category);
                      document.getElementById("schemes")?.scrollIntoView({ behavior: "smooth" });
                    }}
                  >
                    <span className="scheme-folder-tab" />
                    <span className="scheme-folder-icon">{categorySchemes[0]?.icon || "📁"}</span>
                    <span className="scheme-folder-name">{category}</span>
                    <span className="scheme-folder-count">
                      {categorySchemes.length} {categorySchemes.length === 1 ? "scheme" : "schemes"}
                    </span>
                    <span className="scheme-folder-open">Open folder →</span>
                  </button>
                ))}
              </div>
            ) : (
              <div className="scheme-folder-content">
                <div className="scheme-category-heading">
                  <button
                    className="text-button scheme-back-button"
                    type="button"
                    onClick={() => setCategoryFilter("all")}
                  >
                    ← All folders
                  </button>
                  <h3>{categoryFilter}</h3>
                  <span>
                    {categoryGroupedSchemes.get(categoryFilter)?.length || 0} schemes
                  </span>
                </div>
                <div className="scheme-grid">
                  {(categoryGroupedSchemes.get(categoryFilter) || []).map((scheme) => (
                    <article className="scheme-card" key={scheme.id}>
                      <div className="scheme-card-top">
                        <div className="scheme-icon">{scheme.icon}</div>
                        <span className={`scheme-status status-${scheme.lifecycleStatus}`}>
                          {lifecycleLabels[scheme.lifecycleStatus] || "Needs verification"}
                        </span>
                      </div>
                      <h3>{scheme.title}</h3>
                      <p>{scheme.description}</p>
                      <div className="scheme-metadata">
                        <span>
                          {scheme.scope === "state"
                            ? regionNames.get(scheme.stateCode) || scheme.stateCode
                            : "Central scheme"}
                        </span>
                        <span>
                          Last verified:{" "}
                          {scheme.lastVerifiedAt
                            ? new Date(`${scheme.lastVerifiedAt}T00:00:00`).toLocaleDateString()
                            : "Not recorded"}
                        </span>
                        {scheme.validUntil && (
                          <span>Valid through: {new Date(`${scheme.validUntil}T00:00:00`).toLocaleDateString()}</span>
                        )}
                      </div>
                      <a
                        className="scheme-source-link"
                        href={scheme.eligibilitySourceUrl || scheme.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Eligibility source ↗
                      </a>
                      <a
                        className="learn-more"
                        href={scheme.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Official Website ↗
                      </a>
                      <button
                        className={`save-scheme-button${savedSchemeIds.has(scheme.id) ? " saved" : ""}`}
                        type="button"
                        onClick={() => toggleSavedScheme(scheme)}
                      >
                        {currentUser
                          ? savedSchemeIds.has(scheme.id)
                            ? "Saved · remove"
                            : "Save scheme"
                          : "Login to save"}
                      </button>
                    </article>
                  ))}
                </div>
              </div>
            )
          ) : apiError ? (
            <p className="no-results" role="alert">The scheme catalogue could not be loaded.</p>
          ) : (
            <p className="no-results">No schemes match your search. Try another term.</p>
          )}
        </section>

        <section className="eligibility-section" id="eligibility">
          <div>
            <span>QUICK &amp; SIMPLE</span>
            <h2>Find Schemes for Your Needs</h2>
            <p>Get a shortlist based on the type of support you are looking for.</p>
          </div>
          <button
            className="primary-btn action-btn"
            type="button"
            aria-controls="eligibility-checker"
            onClick={() => document.getElementById("eligibility-checker")?.scrollIntoView({
              behavior: "smooth",
              block: "start",
            })}
          >
            Check eligibility options ↓
          </button>
        </section>

        <section className="eligibility-checker" id="eligibility-checker">
            <h2>Find schemes to explore</h2>
            <p>
              Choose the option that best describes you. This finder suggests
              schemes to review; it does not determine official eligibility.
            </p>
            <form onSubmit={handleEligibilityCheck}>
              {eligibilityOptionsLoading ? (
                <p role="status">Loading eligibility options...</p>
              ) : eligibilityOptionsError ? (
                <p className="form-message error" role="alert">
                  Eligibility options could not be loaded. Please refresh and try again.
                </p>
              ) : (
                <fieldset className="eligibility-options">
                  <legend>I am looking for support as a...</legend>
                  {eligibilityOptions.map((option) => (
                    <label
                      className={`eligibility-option${eligibilityAudience === option.value ? " selected" : ""}`}
                      key={option.value}
                    >
                      <input
                        type="radio"
                        name="eligibilityAudience"
                        value={option.value}
                        checked={eligibilityAudience === option.value}
                        onChange={() => {
                          setEligibilityAudience(option.value);
                          setEligibilityChecked(false);
                          setEligibilityError("");
                          setSuggestedSchemes([]);
                        }}
                        required
                      />
                      <span className="eligibility-option-icon">
                        {eligibilityOptionIcons[option.value] || "📁"}
                      </span>
                      <span>{option.label}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <div className="eligibility-profile-grid">
                <label>
                  Age
                  <input
                    type="number"
                    name="age"
                    min="0"
                    max="120"
                    step="1"
                    value={eligibilityProfile.age}
                    onChange={(event) =>
                      setEligibilityProfile((profile) => ({ ...profile, age: event.target.value }))
                    }
                    required
                  />
                </label>
                <label>
                  Annual family income (₹)
                  <input
                    type="number"
                    name="annualFamilyIncome"
                    min="0"
                    max="1000000000"
                    step="1"
                    value={eligibilityProfile.annualFamilyIncome}
                    onChange={(event) =>
                      setEligibilityProfile((profile) => ({
                        ...profile,
                        annualFamilyIncome: event.target.value,
                      }))
                    }
                    required
                  />
                </label>
                <label>
                  State / Union Territory
                  <select
                    value={eligibilityProfile.stateCode}
                    onChange={(event) =>
                      setEligibilityProfile((profile) => ({
                        ...profile,
                        stateCode: event.target.value,
                        district: "",
                      }))
                    }
                    required
                  >
                    <option value="" disabled>Select your state/UT</option>
                    {indianRegions.map((region) => (
                      <option key={region.code} value={region.code}>{region.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  District (if relevant)
                  <input
                    type="text"
                    value={eligibilityProfile.district}
                    maxLength={100}
                    autoComplete="address-level2"
                    onChange={(event) =>
                      setEligibilityProfile((profile) => ({
                        ...profile,
                        district: event.target.value,
                      }))
                    }
                  />
                </label>
                <label>
                  Occupation (if relevant)
                  <select
                    value={eligibilityProfile.occupation}
                    onChange={(event) =>
                      setEligibilityProfile((profile) => ({
                        ...profile,
                        occupation: event.target.value,
                      }))
                    }
                  >
                    <option value="">Select if relevant</option>
                    {occupationOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Gender (optional)
                  <select
                    value={eligibilityProfile.gender}
                    onChange={(event) =>
                      setEligibilityProfile((profile) => ({
                        ...profile,
                        gender: event.target.value,
                      }))
                    }
                  >
                    <option value="">Prefer not to specify</option>
                    {genderOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Family category (optional)
                  <select
                    value={eligibilityProfile.familyCategory}
                    onChange={(event) =>
                      setEligibilityProfile((profile) => ({
                        ...profile,
                        familyCategory: event.target.value,
                      }))
                    }
                  >
                    <option value="">Prefer not to specify</option>
                    {familyCategoryOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </select>
                </label>
              </div>
              <p className="eligibility-privacy-note">
                These details are used only for this check and are not saved to your account.
              </p>
              {eligibilityError && (
                <p className="form-message error" role="alert">
                  Could not check matching schemes: {eligibilityError}
                </p>
              )}
              <button
                className="profile-save eligibility-submit"
                type="submit"
                disabled={
                  eligibilityBusy ||
                  eligibilityOptionsLoading ||
                  Boolean(eligibilityOptionsError) ||
                  !eligibilityAudience ||
                  !eligibilityProfile.age ||
                  !eligibilityProfile.annualFamilyIncome ||
                  !eligibilityProfile.stateCode
                }
              >
                {eligibilityBusy ? "Finding..." : "Check matching schemes"}
              </button>
            </form>
            {eligibilityChecked && (
              <div className="eligibility-results" aria-live="polite">
                <h3>Potential schemes to review</h3>
                {suggestedSchemes.length ? suggestedSchemes.map((scheme) => (
                  <article className="scheme-match" key={scheme.id}>
                    <div>
                      <span className={`match-status ${scheme.matchStatus || "needs_review"}`}>
                        {scheme.matchStatus === "potential_match"
                          ? "Recorded criteria match"
                          : "More details / verification needed"}
                      </span>
                      <strong>{scheme.icon} {scheme.title}</strong>
                      <p>{scheme.description}</p>
                      {scheme.eligibilityNotes?.map((note) => (
                        <p className="eligibility-review-note" key={note}>{note}</p>
                      ))}
                    </div>
                    <div className="scheme-match-links">
                      <a
                        href={scheme.eligibilitySourceUrl || scheme.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Eligibility source ↗
                      </a>
                      <a href={scheme.url} target="_blank" rel="noopener noreferrer">
                        Official website ↗
                      </a>
                    </div>
                  </article>
                )) : <p>No catalogued schemes match this option yet.</p>}
                <p className="eligibility-note">
                  Conditions and benefits can change. Confirm the latest details
                  with the official scheme portal before applying.
                </p>
              </div>
            )}
        </section>

        <section className="feedback-section" id="feedback" aria-labelledby="feedback-title">
          <div className="feedback-heading">
            <span>YOUR FEEDBACK</span>
            <h2 id="feedback-title">Help us improve JanSuvidha</h2>
            <p>Share a suggestion, report an issue, or tell us about a scheme.</p>
          </div>
          <form className="feedback-form" onSubmit={handleFeedbackSubmit}>
            <div className="feedback-form-row">
              <label>
                Name (optional)
                <input
                  name="name"
                  value={feedbackDraft.name}
                  maxLength={100}
                  autoComplete="name"
                  onChange={(event) => {
                    setFeedbackSent(false);
                    setFeedbackDraft((draft) => ({ ...draft, name: event.target.value }));
                  }}
                />
              </label>
              <label>
                Email (optional)
                <input
                  type="email"
                  name="email"
                  value={feedbackDraft.email}
                  maxLength={254}
                  autoComplete="email"
                  onChange={(event) => {
                    setFeedbackSent(false);
                    setFeedbackDraft((draft) => ({ ...draft, email: event.target.value }));
                  }}
                />
              </label>
            </div>
            <label>
              Feedback type
              <select
                value={feedbackDraft.category}
                onChange={(event) => {
                  setFeedbackSent(false);
                  setFeedbackDraft((draft) => ({ ...draft, category: event.target.value }));
                }}
              >
                <option value="suggestion">Suggestion</option>
                <option value="bug">Website issue</option>
                <option value="scheme">Scheme information</option>
                <option value="accessibility">Accessibility</option>
                <option value="other">Other</option>
              </select>
            </label>
            <label>
              Your feedback
              <textarea
                value={feedbackDraft.message}
                minLength={10}
                maxLength={2000}
                rows={5}
                placeholder="Tell us how we can help..."
                onChange={(event) => {
                  setFeedbackSent(false);
                  setFeedbackDraft((draft) => ({ ...draft, message: event.target.value }));
                }}
                required
              />
            </label>
            {feedbackError && <p className="form-message error" role="alert">{feedbackError}</p>}
            {feedbackSent && <p className="form-message success" role="status">Thank you! Your feedback has been submitted.</p>}
            <button className="profile-save" type="submit" disabled={feedbackBusy}>
              {feedbackBusy ? "Submitting..." : "Submit feedback"}
            </button>
          </form>
        </section>

        <section className="about-section" id="about">
          <h2>About JanSuvidha</h2>
          <p>
            JanSuvidha is a student-developed digital portal concept designed
            to make government scheme information easier to explore.
          </p>
        </section>
      </main>

      <footer>
        <h2>JanSuvidha</h2>
        <p>Independent scheme information portal · Not affiliated with a government department</p>
        <p>Always verify eligibility and apply through the official scheme portal.</p>
        <p className="footer-contact">
          Helpline:{" "}
          <a href="mailto:jansuvidha@gmail.com">jansuvidha@gmail.com</a>
          {" · "}
          <a href="tel:+919878787878">+91 9878787878</a>
        </p>
        <p>© {new Date().getFullYear()} JanSuvidha. All rights reserved.</p>
      </footer>

      {authMode && (
        <div
          className="auth-overlay open"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !authBusy) {
              setAuthMode(null);
            }
          }}
        >
          <section
            className="auth-box"
            ref={authDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="auth-title"
          >
            <button
              className="close-btn"
              type="button"
              aria-label="Close dialog"
              disabled={authBusy}
              onClick={() => setAuthMode(null)}
            >
              ×
            </button>
            <h2 id="auth-title">
              {authMode === "login" ? "Welcome Back!" : "Create Your Account"}
            </h2>
            <p>
              {authMode === "login" ? "Login to JanSuvidha" : "Register on JanSuvidha"}
            </p>
            <form onSubmit={handleAuthSubmit}>
              {authMode === "register" && (
                <>
                  <input
                    type="text"
                    placeholder="Full Name"
                    aria-label="Full Name"
                    autoComplete="name"
                    autoFocus
                    minLength={2}
                    maxLength={100}
                    value={fullName}
                    onChange={(event) => setFullName(event.target.value)}
                    required
                  />
                  <input
                    type="tel"
                    placeholder="Phone Number (optional)"
                    aria-label="Phone Number"
                    autoComplete="tel"
                    minLength={10}
                    maxLength={20}
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                  />
                </>
              )}
              {authMode === "login" && (
                <div className="auth-method-switch" aria-label="Login method">
                  <button
                    type="button"
                    className={loginMethod === "email" ? "active" : ""}
                    onClick={() => setLoginMethod("email")}
                  >
                    Email
                  </button>
                  <button
                    type="button"
                    className={loginMethod === "phone" ? "active" : ""}
                    onClick={() => setLoginMethod("phone")}
                  >
                    Phone
                  </button>
                </div>
              )}
              {authMode === "register" || loginMethod === "email" ? (
                <input
                  type="email"
                  placeholder="Email Address"
                  aria-label="Email Address"
                  autoComplete="email"
                  autoFocus={authMode === "login"}
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              ) : (
                <input
                  type="tel"
                  placeholder="Phone Number"
                  aria-label="Phone Number"
                  autoComplete="tel"
                  autoFocus
                  minLength={10}
                  maxLength={20}
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  required
                />
              )}
              <input
                type="password"
                placeholder="Password"
                aria-label="Password"
                autoComplete={authMode === "login" ? "current-password" : "new-password"}
                minLength={8}
                maxLength={128}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
              />
              {authError && <p className="form-message error" role="alert">{authError}</p>}
              <button className="auth-submit" type="submit" disabled={authBusy}>
                {authBusy
                  ? "Please wait..."
                  : authMode === "login"
                    ? "Login"
                    : "Create account"}
              </button>
            </form>
            <p className="auth-switch">
              {authMode === "login" ? "New user? " : "Already registered? "}
              <button
                type="button"
                disabled={authBusy}
                onClick={() =>
                  openAuth(authMode === "login" ? "register" : "login")
                }
              >
                {authMode === "login" ? "Create Account" : "Login"}
              </button>
            </p>
          </section>
        </div>
      )}
    </>
  );
}

export default App;
