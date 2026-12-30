package updater

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Cocoa
#import <Cocoa/Cocoa.h>

// Sparkle の SPUStandardUpdaterController のうち、使うものだけの宣言。
@protocol SparkleUpdaterController
- (instancetype)initWithStartingUpdater:(BOOL)start updaterDelegate:(id)updater userDriverDelegate:(id)driver;
- (void)checkForUpdates:(id)sender;
@end

static id<SparkleUpdaterController> controller;

static void startUpdater(void) {
	dispatch_async(dispatch_get_main_queue(), ^{
		if (controller != nil) return;
		// scripts/bundle.sh に版を渡さずに作った .app は 0.0.0 になる。作業中のコードを配布の版で置き換えない。
		NSString *version = [NSBundle.mainBundle objectForInfoDictionaryKey:@"CFBundleShortVersionString"];
		if (version == nil || [version isEqualToString:@"0.0.0"]) return;
		NSURL *url = [NSBundle.mainBundle.privateFrameworksURL URLByAppendingPathComponent:@"Sparkle.framework"];
		NSBundle *sparkle = [NSBundle bundleWithURL:url];
		if (sparkle == nil) return;
		NSError *error = nil;
		if (![sparkle loadAndReturnError:&error]) {
			NSLog(@"Sparkle を読み込めない: %@", error);
			return;
		}
		Class type = [sparkle classNamed:@"SPUStandardUpdaterController"];
		controller = [(id<SparkleUpdaterController>)[type alloc] initWithStartingUpdater:YES updaterDelegate:nil userDriverDelegate:nil];

		// Wails のアプリメニューは role で作られ、Go から項目を足せないので、AppKit のメニューに直接足す。
		NSMenu *menu = [NSApp.mainMenu itemAtIndex:0].submenu;
		NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:@"アップデートを確認…" action:@selector(checkForUpdates:) keyEquivalent:@""];
		item.target = controller;
		[menu insertItem:item atIndex:0];
		[menu insertItem:NSMenuItem.separatorItem atIndex:1];
	});
}
*/
import "C"

// Start は更新の自動の確認を始め、アプリメニューに「アップデートを確認…」を足す。2 回目からは何もしない。
//
// メインメニューができた後(Wails の OnDomReady)に呼ぶ。
func Start() { C.startUpdater() }
