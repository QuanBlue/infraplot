//! The frontend is embedded in the binary. Create an empty folder when it has
//! not been built yet so the backend can still be compiled and tested alone.
fn main() {
    std::fs::create_dir_all("../frontend/dist").expect("create frontend/dist");
    println!("cargo:rerun-if-changed=../frontend/dist");
    println!("cargo:rerun-if-changed=migrations");
}
