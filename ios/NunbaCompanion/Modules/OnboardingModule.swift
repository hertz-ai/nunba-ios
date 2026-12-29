//
//  OnboardingModule.swift
//  NunbaCompanion
//
//  iOS sibling of Android views/OnboardingModule.java.
//
//  The Android module has ~50 methods covering signup state, theme,
//  parental info, etc. — most of which are no-ops once the user has
//  logged in. This iOS port covers the THREE methods that the shared
//  JS (js/shared/services/) actually calls at runtime today:
//
//      getUser_id(callback)       — returns persisted user_id string
//      getAccessToken(callback)   — returns persisted Bearer token
//      publishToWamp(topic, payload) — fan-out to AutobahnConnectionManager
//
//  Storage choices:
//    user_id     → UserDefaults (non-sensitive, shared across launches)
//    accessToken → Keychain     (sensitive, survives reinstalls only if
//                                  iCloud Keychain is enabled)
//
//  Adding a new method = add it here AND mirror in OnboardingModule.m.
//  Adding stub returns for legacy methods is a no-op pattern — see
//  the bottom of this file.
//

import Foundation
import Security
import React
import UIKit

@objc(OnboardingModule)
final class OnboardingModule: NSObject {

  // ─── Storage keys ──────────────────────────────────────────────

  static let userIdDefaultsKey = "com.hertzai.nunbacompanion.userId"
  static let accessTokenKeychainAccount = "com.hertzai.nunbacompanion.accessToken"
  static let pageStateDefaultsKey = "com.hertzai.nunbacompanion.pageState"
  static let studentNameDefaultsKey = "com.hertzai.nunbacompanion.studentName"
  static let studentEmailDefaultsKey = "com.hertzai.nunbacompanion.studentEmail"
  static let accountEmailDefaultsKey = "com.hertzai.nunbacompanion.accountEmail"
  static let studentPhoneDefaultsKey = "com.hertzai.nunbacompanion.studentPhone"

  // ─── React Native bridge requirements ──────────────────────────

  @objc static func requiresMainQueueSetup() -> Bool { false }

  // MARK: — User ID

  @objc(getUser_id:)
  func getUser_id(_ callback: @escaping RCTResponseSenderBlock) {
    let userId = Self.persistedUserId() ?? ""
    callback([userId])
  }

  /// Test-friendly accessor used by XCTests and by the FleetCommandReceiver
  /// to scope incoming notifications. Public on the class so tests don't
  /// have to reach through the RN bridge.
  static func persistedUserId() -> String? {
    UserDefaults.standard.string(forKey: userIdDefaultsKey)
  }

  /// Another account's email never outlives the switch: its own login answer
  /// writes it again when it names one (setAccountEmail).
  static func setPersistedUserId(_ id: String?) {
    if (id ?? "") != (persistedUserId() ?? "") {
      UserDefaults.standard.removeObject(forKey: accountEmailDefaultsKey)
    }
    if let id, !id.isEmpty {
      UserDefaults.standard.set(id, forKey: userIdDefaultsKey)
    } else {
      UserDefaults.standard.removeObject(forKey: userIdDefaultsKey)
    }
  }

  // MARK: — Access token (Keychain-backed)

  @objc(getAccessToken:)
  func getAccessToken(_ callback: @escaping RCTResponseSenderBlock) {
    let token = Self.readToken() ?? ""
    callback([token])
  }

  /// Public for tests + for FCM bootstrap to seed a token after login.
  static func readToken() -> String? {
    #if DEBUG
    // UI tests start signed in with `-uiTestAccessToken x`. A launch argument
    // lasts for that launch only: the saved login is neither read nor changed.
    if let token = UserDefaults.standard
        .volatileDomain(forName: UserDefaults.argumentDomain)["uiTestAccessToken"] as? String {
      return token
    }
    #endif
    return KeychainStore.readString(account: accessTokenKeychainAccount)
  }

  @discardableResult
  static func writeToken(_ token: String?) -> Bool {
    // Per-install: don't migrate the user's session token to a new
    // device via iCloud Keychain backup. They should re-authenticate
    // on the new device.
    KeychainStore.writeString(token, account: accessTokenKeychainAccount,
                              accessible: .deviceOnly)
  }

  /// Persist a Bearer token from JS (login response handler).
  /// Without this, getAccessToken() always returns "" and every
  /// authenticated REST call from socialApi.js gets a 401 (review H3).
  @objc(setAccessToken:resolver:rejecter:)
  func setAccessToken(
    _ token: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    let ok = Self.writeToken(token.isEmpty ? nil : token)
    if ok {
      resolve(["stored": true])
    } else {
      reject("KEYCHAIN_WRITE_FAILED", "Could not persist access token", nil)
    }
  }

  /// Persist a user id from JS (login flow). Mirror of
  /// setAccessToken — covers the contract gap on the read side.
  @objc(setUser_id:resolver:rejecter:)
  func setUser_id(
    _ userId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    Self.setPersistedUserId(userId.isEmpty ? nil : userId)
    resolve(["stored": true])
  }

  // MARK: — Sign in again

  /// "Sign in" on the shared error banner, as Android's openLogin. The app's
  /// own login link opens the SessionRelogin screen (App.tsx `linking`),
  /// which sends a code only when the person asks for one.
  static let loginURL = URL(string: "nunba://login")!
  static var openURL: (URL) -> Void = { url in
    DispatchQueue.main.async { UIApplication.shared.open(url) }
  }

  @objc(openLogin)
  func openLogin() {
    Self.openURL(Self.loginURL)
  }

  // MARK: — Account email

  /// The verified account email, as Android's getAccountEmail answers
  /// LOGGED_IN_EMAIL: the vendored services/socialAuth.js sends it with the
  /// account token to /api/social/auth/link-hevolve for the HARTOS social
  /// token (kept in memory there, never stored). Only setAccountEmail writes
  /// it; the email typed in the sign-up form (createStudentNameAndEmail) is
  /// kept apart, as Android's "email_address" is. "" when none is stored, as
  /// on Android.
  @objc(getAccountEmail:)
  func getAccountEmail(_ callback: @escaping RCTResponseSenderBlock) {
    callback([UserDefaults.standard.string(forKey: Self.accountEmailDefaultsKey) ?? ""])
  }

  /// The email a login answer named for the signed-in account. Called after
  /// setUser_id, which drops the previous account's.
  @objc(setAccountEmail:)
  func setAccountEmail(_ email: String) {
    setOrClear(email, key: Self.accountEmailDefaultsKey, in: .standard)
  }

  // MARK: — WAMP publish bridge

  /// publishToWamp(topic, payload) — JS calls this from computePolicy.js
  /// to push a compute request through the long-lived WAMP session that
  /// AutobahnConnectionManager owns. The Swift WAMP client lives in
  /// AutobahnConnectionManager.swift; we just forward.
  /// Returns a promise resolving { published: true/false } so JS gets
  /// back-pressure on dropped publishes (H10).
  @objc(publishToWamp:payload:resolver:rejecter:)
  func publishToWamp(
    _ topic: String,
    payload: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !topic.isEmpty else {
      // RCTLogWarn is a C macro — not Swift-callable. Use NSLog.
      NSLog("[OnboardingModule] publishToWamp: empty topic, ignored")
      resolve(["published": false, "reason": "empty topic"])
      return
    }
    let attempted = AutobahnConnectionManager.shared.publish(
      topic: topic, payload: payload
    )
    resolve(["published": attempted])
  }

  // MARK: — Community room subscription bridge (#53)

  /// subscribeCommunity(communityId) — JS calls this from
  /// CommunityDetailScreen when the user opens a community room so the
  /// long-lived AutobahnConnectionManager session subscribes to
  /// com.hertzai.hevolve.community.{id} and forwards that room's
  /// post/comment events through SocialEventEmitter ("socialEvent"),
  /// the same channel the per-user social topic already uses. Web +
  /// desktop subscribe to the same topic via crossbarWorker.js.
  @objc(subscribeCommunity:resolver:rejecter:)
  func subscribeCommunity(
    _ communityId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    guard !communityId.isEmpty else {
      NSLog("[OnboardingModule] subscribeCommunity: empty communityId, ignored")
      resolve(["subscribed": false, "reason": "empty communityId"])
      return
    }
    AutobahnConnectionManager.shared.subscribeCommunity(communityId: communityId)
    resolve(["subscribed": true])
  }

  /// unsubscribeCommunity(communityId) — JS calls this when the user
  /// leaves the room so the session stops receiving that community's
  /// events. Idempotent; safe for a community we never joined.
  @objc(unsubscribeCommunity:resolver:rejecter:)
  func unsubscribeCommunity(
    _ communityId: String,
    resolver resolve: @escaping RCTPromiseResolveBlock,
    rejecter reject: @escaping RCTPromiseRejectBlock
  ) {
    AutobahnConnectionManager.shared.unsubscribeCommunity(communityId: communityId)
    resolve(["unsubscribed": true])
  }

  // MARK: — Signup page-state persistence

  /// SignUpCombined.js persists its in-progress signup navigation state
  /// via createPageState(json) and restores it via getPageState(callback)
  /// on mount. iOS sibling of the Android createPageState/getPageState
  /// pair. The payload is non-sensitive navigation JSON → UserDefaults.
  ///
  /// Without these, OnboardingModule.getPageState was `undefined` on iOS,
  /// the JS call threw, the screen's `isReady` gate never flipped, and
  /// SignUpCombined rendered `null` (blank screen) — see review of the
  /// iOS port.
  @objc(createPageState:)
  func createPageState(_ state: String) {
    if state.isEmpty {
      UserDefaults.standard.removeObject(forKey: Self.pageStateDefaultsKey)
    } else {
      UserDefaults.standard.set(state, forKey: Self.pageStateDefaultsKey)
    }
  }

  /// Returns the persisted signup page state JSON, or "" when none has
  /// been stored yet. JS treats the empty string as "no saved state".
  @objc(getPageState:)
  func getPageState(_ callback: @escaping RCTResponseSenderBlock) {
    let state = UserDefaults.standard.string(forKey: Self.pageStateDefaultsKey) ?? ""
    callback([state])
  }

  // MARK: — Signup name/email/phone persistence

  /// PhoneEmailandName.js persists the entered signup details via
  /// createStudentNameAndEmail(name, email, phone) on Submit and restores
  /// them via getStudentNameAndEmail(callback) on mount. iOS sibling of
  /// the Android createStudentNameAndEmail/getStudentNameAndEmail pair.
  /// The payload is non-sensitive onboarding input → UserDefaults.
  ///
  /// Without these, the JS guard skipped the save entirely on iOS, so
  /// re-opening the signup form lost the user's entered details.
  @objc(createStudentNameAndEmail:email:phone:)
  func createStudentNameAndEmail(_ name: String, email: String, phone: String) {
    let defaults = UserDefaults.standard
    setOrClear(name, key: Self.studentNameDefaultsKey, in: defaults)
    setOrClear(email, key: Self.studentEmailDefaultsKey, in: defaults)
    setOrClear(phone, key: Self.studentPhoneDefaultsKey, in: defaults)
  }

  /// Returns the persisted [name, email, phone] to the JS callback. Each
  /// slot is NSNull (→ JS `null`) when nothing has been stored, because
  /// the JS restore handler keys off `value != null` per field.
  @objc(getStudentNameAndEmail:)
  func getStudentNameAndEmail(_ callback: @escaping RCTResponseSenderBlock) {
    let defaults = UserDefaults.standard
    callback([
      defaults.string(forKey: Self.studentNameDefaultsKey) ?? NSNull(),
      defaults.string(forKey: Self.studentEmailDefaultsKey) ?? NSNull(),
      defaults.string(forKey: Self.studentPhoneDefaultsKey) ?? NSNull(),
    ])
  }

  private func setOrClear(_ value: String, key: String, in defaults: UserDefaults) {
    if value.isEmpty {
      defaults.removeObject(forKey: key)
    } else {
      defaults.set(value, forKey: key)
    }
  }
}
