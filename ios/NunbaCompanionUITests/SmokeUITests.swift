//
//  SmokeUITests.swift
//  NunbaCompanionUITests
//
//  Boot-only + light navigation smoke tests. Catches:
//
//    • Build artifacts that compile but crash on launch
//      (missing Info.plist keys, UIKit assertions, RN bridge wiring)
//    • Splash screen that never advances
//    • Root component that fails to render text
//    • JS bundle that fails to load (Metro unreachable + no fallback)
//    • RN bridge wiring missing required emitters
//    • Auth-loading → SignUp transition lifecycle
//
//  These do NOT cover business logic — that's XCTest's job. This is
//  the "did the app even boot and survive" floor.
//

import XCTest

final class SmokeUITests: XCTestCase {

  override func setUp() {
    super.setUp()
    continueAfterFailure = false
  }

  /// Boot the app, wait for the RN root, snapshot.
  func test_appLaunches_andRendersRoot() throws {
    let app = XCUIApplication()
    app.launch()

    let appeared = waitForRootText(app, timeout: 60)

    let screenshot = XCUIScreen.main.screenshot()
    let attachment = XCTAttachment(screenshot: screenshot)
    attachment.name = appeared
      ? "app-launched-\(deviceLabel())"
      : "app-FAILED-\(deviceLabel())"
    attachment.lifetime = .keepAlways
    add(attachment)

    if !appeared {
      let hierarchy = app.debugDescription
      let hierAttachment = XCTAttachment(string: hierarchy)
      hierAttachment.name = "ui-hierarchy-on-failure"
      hierAttachment.lifetime = .keepAlways
      add(hierAttachment)

      let allStaticTexts = app.staticTexts.allElementsBoundByIndex.map { $0.label }
      let textsAttachment = XCTAttachment(string: allStaticTexts.joined(separator: "\n"))
      textsAttachment.name = "all-static-texts-on-failure"
      textsAttachment.lifetime = .keepAlways
      add(textsAttachment)

      print("== ALL STATIC TEXTS ==")
      print(allStaticTexts.joined(separator: "\n"))
      print("== APP HIERARCHY ==")
      print(hierarchy)
    }

    XCTAssertTrue(
      appeared,
      "The app did not get past the splash within 60s. " +
      "See attached screenshot + UI hierarchy."
    )
  }

  /// Cold-launch twice. Catches AppDelegate idempotency bugs +
  /// state-leak issues + JS bundle caching errors.
  func test_appLaunches_twice_withoutCrash() throws {
    let app = XCUIApplication()

    app.launch()
    XCTAssertTrue(waitForRootText(app, timeout: 60), "First launch failed")

    app.terminate()

    // Second cold launch — RN bundle should be cached, faster.
    app.launch()
    XCTAssertTrue(waitForRootText(app, timeout: 45),
                  "Second launch failed — possible state-leak or AppDelegate idempotency bug")
  }

  /// App stays running for 5s after the initial render. Catches
  /// crashes that fire AFTER first paint (e.g. AutobahnConnectionManager
  /// connect() throwing on the WAMP queue, FleetCommandReceiver
  /// crash on remote-notification registration error).
  func test_appStaysAlive_fiveSecondsAfterRender() throws {
    let app = XCUIApplication()
    app.launch()

    XCTAssertTrue(waitForRootText(app, timeout: 60), "Initial render failed")

    // Soak for 5s. If any background queue (Autobahn reconnect timer,
    // PeerLink crypto, FleetCommand event emitter) crashes, the app
    // exits and the next assertion fails.
    let exp = expectation(description: "soak")
    DispatchQueue.main.asyncAfter(deadline: .now() + 5.0) { exp.fulfill() }
    wait(for: [exp], timeout: 6.0)

    XCTAssertEqual(app.state, .runningForeground,
                   "App died within 5s of first render — check for background-queue crash")

    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = "soak-test-\(deviceLabel())"
    attachment.lifetime = .keepAlways
    add(attachment)
  }

  /// App handles backgrounding without crashing on resume. Common
  /// regression: AppDelegate's WAMP connection or scene lifecycle
  /// fights iOS's app-lifecycle assertions.
  ///
  /// Flake fix (#223): the previous version used `sleep(2)` between
  /// state transitions and asserted on `app.state` immediately
  /// after.  On slow simulators the transition takes 3-5 s
  /// (especially after a heavy launch with WAMP + native module
  /// init), so the assertion fires before iOS's lifecycle queue has
  /// processed the home-press / activate.  Now polls with a deadline
  /// so we don't fail-fast on transient state mismatches.
  func test_appHandlesBackgroundResume() throws {
    let app = XCUIApplication()
    app.launch()
    XCTAssertTrue(waitForRootText(app, timeout: 60), "Initial render failed")

    // Background. Sign-up asks for speech recognition as it opens, and iOS
    // ignores the home button while that alert is up: clear it, press again.
    let deadline = Date(timeIntervalSinceNow: 30)
    var inBackground = false
    while !inBackground && Date() < deadline {
      dismissSystemAlert()
      XCUIDevice.shared.press(.home)
      inBackground = waitForAppState(
        app, [.runningBackground, .runningBackgroundSuspended], timeout: 5)
    }
    XCTAssertTrue(inBackground, "App did not go to the background within 30s of home-press")

    // Resume — activate then poll for the state transition.
    app.activate()
    XCTAssertTrue(
      waitForAppState(app, [.runningForeground], timeout: 10),
      "App did not return to foreground within 10s of activate")
  }

  /// Open Inbox as a person does: home strip, More, Inbox. The strip shows
  /// seven features and Inbox is not one of them. Catches:
  ///   - no button left that opens Inbox
  ///   - Inbox route not registered in App.tsx
  ///   - InboxScreen import path drifting after a manifest sync
  ///   - FilterChips failing to render on iOS
  ///
  /// The home strip needs a login. These arguments give this launch one that
  /// no server accepts, for no real account (see OnboardingModule.readToken).
  func test_navigatesToInbox_viaMore() throws {
    let app = XCUIApplication()
    app.launchArguments = ["-uiTestAccessToken", "ui-test",
                           "-com.hertzai.nunbacompanion.userId", "0"]
    app.launch()
    XCTAssertTrue(waitForRootText(app, timeout: 60), "Initial render failed")

    let more = app.buttons["More"].firstMatch
    XCTAssertTrue(waitDismissingAlerts(for: more, timeout: 30),
                  "More never appeared on the home strip")
    more.tap()

    // Without a label of its own, a tile's label starts with its icon glyph.
    let inboxTile = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label ENDSWITH 'Inbox'")).firstMatch
    XCTAssertTrue(waitDismissingAlerts(for: inboxTile, timeout: 10),
                  "Inbox is not in All Features, so nothing opens it")
    inboxTile.tap()

    // Only the Inbox screen has these filter chips.
    let allChip = app.descendants(matching: .any)
      .matching(NSPredicate(format: "label BEGINSWITH 'All'"))
      .matching(NSPredicate(format: "NOT label BEGINSWITH 'All Features'")).firstMatch
    XCTAssertTrue(waitDismissingAlerts(for: allChip, timeout: 15),
                  "The Inbox screen didn't render after the tap")
  }

  /// Poll-with-deadline helper for XCUITest lifecycle assertions.
  /// Returns true the moment `app.state` is one of the targets; false if the
  /// timeout elapses without a match.  250 ms granularity balances
  /// CPU cost against test latency — the transition typically lands
  /// in 1-3 s on a warm simulator, 3-5 s on a cold one.
  private func waitForAppState(
    _ app: XCUIApplication,
    _ targets: [XCUIApplication.State],
    timeout: TimeInterval = 10
  ) -> Bool {
    let deadline = Date(timeIntervalSinceNow: timeout)
    while Date() < deadline {
      if targets.contains(app.state) {
        return true
      }
      Thread.sleep(forTimeInterval: 0.25)
    }
    return false
  }

  // MARK: - Helpers

  private func deviceLabel() -> String {
    let device = UIDevice.current
    return "\(device.model)-iOS\(device.systemVersion)"
  }

  /// Wait until the app has left the splash, dismissing system alerts
  /// (Speech Recognition, Microphone, Notifications) along the way.
  ///
  /// The signal is App.tsx's "root-loaded" identifier, there from the end of
  /// the splash on. The splash's own title is not one: it is up for 1.5 s,
  /// and a slow machine that missed it waited here until the timeout.
  private func waitForRootText(_ app: XCUIApplication, timeout: TimeInterval) -> Bool {
    waitDismissingAlerts(
      for: app.descendants(matching: .any)["root-loaded"].firstMatch, timeout: timeout)
  }

  /// UIInterruptionMonitor is unreliable for alerts that appear DURING a
  /// wait (it needs a fresh app interaction to fire), so this polls.
  private func waitDismissingAlerts(for element: XCUIElement, timeout: TimeInterval) -> Bool {
    let deadline = Date(timeIntervalSinceNow: timeout)
    while Date() < deadline {
      if element.exists { return true }
      dismissSystemAlert()
      Thread.sleep(forTimeInterval: 0.5)
    }
    return element.exists
  }

  /// Tap the most permissive button of the SpringBoard alert, if one is up.
  private func dismissSystemAlert() {
    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    for label in ["Allow", "OK", "Allow While Using App", "Allow Once", "Don\u{2019}t Allow", "Don't Allow"] {
      let button = springboard.buttons[label]
      if button.exists {
        button.tap()
        return
      }
    }
  }
}
